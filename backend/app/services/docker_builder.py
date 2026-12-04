import io
import logging
import shlex
import tarfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import docker
from docker.errors import APIError, DockerException, ImageNotFound, NotFound

from app.core.config import Settings
from app.services.project_inspector import BuildConfiguration

logger = logging.getLogger(__name__)

_MAX_ERROR_LOG_CHARS = 1500
_CONTAINER_WORKSPACE = "/workspace"


class DockerBuildError(Exception):
    """Raised when an isolated container build fails or Docker is unavailable."""


@dataclass(frozen=True)
class DockerBuildResult:
    success: bool
    error_summary: Optional[str] = None


def _build_workspace_tar(workspace_dir: Path) -> io.BytesIO:
    """Package cloned workspace files into an in-memory tar owned by non-root uid/gid 1000."""
    resolved_root = workspace_dir.resolve()
    buffer = io.BytesIO()

    with tarfile.open(fileobj=buffer, mode="w") as tar:
        root_info = tarfile.TarInfo(name="workspace")
        root_info.type = tarfile.DIRTYPE
        root_info.mode = 0o755
        root_info.uid = 1000
        root_info.gid = 1000
        tar.addfile(root_info)

        for entry in sorted(resolved_root.rglob("*")):
            if entry.is_symlink():
                continue

            resolved_entry = entry.resolve()
            if not resolved_entry.is_relative_to(resolved_root):
                continue

            rel_parts = resolved_entry.relative_to(resolved_root).parts
            if ".git" in rel_parts:
                continue

            arcname = "workspace/" + "/".join(rel_parts)
            info = tar.gettarinfo(str(resolved_entry), arcname=arcname)
            info.uid = 1000
            info.gid = 1000
            info.uname = "builder"
            info.gname = "builder"

            if resolved_entry.is_dir():
                info.mode = 0o755
                tar.addfile(info)
            elif resolved_entry.is_file():
                info.mode = 0o644
                with resolved_entry.open("rb") as file_obj:
                    tar.addfile(info, file_obj)

    buffer.seek(0)
    return buffer


def _summarize_logs(raw_logs: bytes, fallback_message: str) -> str:
    text = raw_logs.decode("utf-8", errors="replace").strip()
    if not text:
        return fallback_message
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    tail = "\n".join(lines[-20:])
    if len(tail) > _MAX_ERROR_LOG_CHARS:
        tail = tail[-_MAX_ERROR_LOG_CHARS:]
    return tail


def _build_container_command(config: BuildConfiguration) -> list[str]:
    if not config.requires_build_step or not config.build_args:
        return config.install_args

    install_part = (
        config.install_args[2]
        if len(config.install_args) == 3 and config.install_args[:2] == ["sh", "-c"]
        else shlex.join(config.install_args)
    )
    build_part = (
        config.build_args[2]
        if len(config.build_args) == 3 and config.build_args[:2] == ["sh", "-c"]
        else shlex.join(config.build_args)
    )
    return ["sh", "-c", f"{install_part} && {build_part}"]


def _ensure_image(client: docker.DockerClient, image_name: str) -> None:
    try:
        client.images.get(image_name)
    except ImageNotFound:
        logger.info("Pulling build base image %s", image_name)
        client.images.pull(image_name)


def run_isolated_docker_build(
    *,
    build_id: str,
    application_id: str,
    workspace_dir: Path,
    build_config: BuildConfiguration,
    settings: Settings,
) -> DockerBuildResult:
    """Execute a validated application build inside an isolated temporary Docker container."""
    client: Optional[docker.DockerClient] = None
    container = None
    tar_buffer: Optional[io.BytesIO] = None

    try:
        client = docker.from_env()
        client.ping()
    except DockerException as exc:
        if client is not None:
            client.close()
        return DockerBuildResult(
            success=False,
            error_summary=(
                "Docker daemon is unavailable or not running. "
                "Start Docker Desktop before triggering container builds."
            ),
        )

    try:
        _ensure_image(client, build_config.base_image)
        tar_buffer = _build_workspace_tar(workspace_dir)

        container = client.containers.create(
            image=build_config.base_image,
            name=f"autohealcloud-build-{build_id}",
            command=_build_container_command(build_config),
            working_dir=_CONTAINER_WORKSPACE,
            user="1000:1000",
            privileged=False,
            cap_drop=["ALL"],
            security_opt=["no-new-privileges:true"],
            network_mode="bridge",
            mem_limit=settings.build_memory_limit,
            nano_cpus=settings.build_nano_cpus,
            pids_limit=settings.build_pids_limit,
            environment={
                "HOME": "/tmp",
                "NPM_CONFIG_CACHE": "/tmp/.npm",
                "PIP_CACHE_DIR": "/tmp/.pip",
                "CI": "true",
            },
            labels={
                "autohealcloud.managed": "true",
                "autohealcloud.build_id": build_id,
                "autohealcloud.application_id": application_id,
            },
            detach=True,
        )

        # Copy workspace archive into / inside container before start (creates /workspace owned by 1000:1000)
        container.put_archive("/", tar_buffer.getvalue())
        tar_buffer.close()
        tar_buffer = None

        container.start()
        wait_result = container.wait(timeout=settings.build_timeout_seconds)
        exit_code = wait_result.get("StatusCode", 1) if isinstance(wait_result, dict) else 1

        if exit_code == 0:
            return DockerBuildResult(success=True, error_summary=None)

        raw_logs = container.logs(stdout=True, stderr=True, tail=50)
        summary = _summarize_logs(
            raw_logs,
            f"Build container exited with non-zero status code {exit_code}.",
        )
        return DockerBuildResult(
            success=False,
            error_summary=f"Build failed (exit code {exit_code}): {summary}",
        )
    except Exception as exc:
        logger.warning("Isolated build %s failed: %s", build_id, exc)
        if container is not None:
            try:
                container.stop(timeout=2)
            except (NotFound, APIError, DockerException):
                pass
        if isinstance(exc, (DockerException, APIError)):
            return DockerBuildResult(
                success=False,
                error_summary=f"Docker build execution error: {exc}",
            )
        return DockerBuildResult(
            success=False,
            error_summary=f"Build timed out or failed unexpectedly ({type(exc).__name__}).",
        )
    finally:
        if tar_buffer is not None:
            tar_buffer.close()
        if container is not None:
            try:
                container.remove(force=True)
            except (NotFound, APIError, DockerException) as cleanup_exc:
                logger.warning("Failed to remove temporary build container %s: %s", build_id, cleanup_exc)
        if client is not None:
            client.close()
