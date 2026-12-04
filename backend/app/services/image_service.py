import io
import json
import logging
import shlex
import tarfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import docker
from docker.errors import APIError, BuildError, DockerException, ImageNotFound

from app.services.project_inspector import BuildConfiguration

logger = logging.getLogger(__name__)

_MAX_BUILD_LOG_CHARS = 1500


class ImageManagementError(Exception):
    """Raised when persistent Docker image creation fails or configuration is invalid."""


@dataclass(frozen=True)
class PersistentImageResult:
    image_tag: str
    reused: bool = False


def build_image_tag(application_id: str, build_id: str) -> str:
    """Create a deterministic, Docker-valid tag tied to application and build IDs."""
    app_part = application_id.replace("-", "")[:12].lower()
    build_part = build_id.replace("-", "")[:12].lower()
    return f"autohealcloud/app-{app_part}:{build_part}"


def _format_run_shell(build_config: BuildConfiguration) -> str:
    install_cmd = (
        build_config.install_args[2]
        if len(build_config.install_args) == 3 and build_config.install_args[:2] == ["sh", "-c"]
        else shlex.join(build_config.install_args)
    )
    if not build_config.requires_build_step or not build_config.build_args:
        return install_cmd

    build_cmd = (
        build_config.build_args[2]
        if len(build_config.build_args) == 3 and build_config.build_args[:2] == ["sh", "-c"]
        else shlex.join(build_config.build_args)
    )
    return f"{install_cmd} && {build_cmd}"


def _generate_dockerfile(build_config: BuildConfiguration) -> str:
    """Generate a hardened server-controlled Dockerfile without executing untrusted repo Dockerfiles."""
    if not build_config.start_args:
        raise ImageManagementError(
            "No supported runtime start command or entrypoint was detected for this project."
        )

    cmd_json = json.dumps(build_config.start_args)

    if build_config.framework == "nodejs":
        run_step = _format_run_shell(build_config)
        return "\n".join(
            [
                f"FROM {build_config.base_image}",
                "WORKDIR /app",
                "COPY --chown=1000:1000 app/ /app/",
                "USER 1000:1000",
                "ENV HOME=/tmp NPM_CONFIG_CACHE=/tmp/.npm PORT=8080 HOST=0.0.0.0",
                f"RUN {run_step}",
                "EXPOSE 8080",
                f"CMD {cmd_json}",
                "",
            ]
        )

    if build_config.framework == "python":
        # Replace /tmp/pydeps target from Stage 2 inspector with persistent /opt/pydeps layer
        install_args = [
            "/opt/pydeps" if arg == "/tmp/pydeps" else arg
            for arg in build_config.install_args
        ]
        run_step = shlex.join(install_args)
        return "\n".join(
            [
                f"FROM {build_config.base_image}",
                (
                    "RUN groupadd -g 1000 appgroup && "
                    "useradd -u 1000 -g 1000 -M -s /sbin/nologin appuser && "
                    "mkdir -p /opt/pydeps && chown 1000:1000 /opt/pydeps"
                ),
                "WORKDIR /app",
                "COPY --chown=1000:1000 app/ /app/",
                "USER 1000:1000",
                (
                    "ENV HOME=/tmp PIP_CACHE_DIR=/tmp/.pip "
                    "PYTHONPATH=/opt/pydeps PATH=/opt/pydeps/bin:$PATH "
                    "PORT=8080 HOST=0.0.0.0 PYTHONUNBUFFERED=1"
                ),
                f"RUN {run_step}",
                "EXPOSE 8080",
                f"CMD {cmd_json}",
                "",
            ]
        )

    raise ImageManagementError(
        f"Unsupported framework '{build_config.framework}' for image packaging."
    )


def _build_context_tar(workspace_dir: Path, dockerfile_content: str) -> io.BytesIO:
    """Package server-generated Dockerfile and workspace files (excluding .git and symlinks)."""
    resolved_root = workspace_dir.resolve()
    buffer = io.BytesIO()

    with tarfile.open(fileobj=buffer, mode="w") as tar:
        df_bytes = dockerfile_content.encode("utf-8")
        df_info = tarfile.TarInfo(name="Dockerfile")
        df_info.size = len(df_bytes)
        df_info.mode = 0o644
        tar.addfile(df_info, io.BytesIO(df_bytes))

        app_dir_info = tarfile.TarInfo(name="app")
        app_dir_info.type = tarfile.DIRTYPE
        app_dir_info.mode = 0o755
        app_dir_info.uid = 1000
        app_dir_info.gid = 1000
        tar.addfile(app_dir_info)

        for entry in sorted(resolved_root.rglob("*")):
            if entry.is_symlink():
                continue

            resolved_entry = entry.resolve()
            if not resolved_entry.is_relative_to(resolved_root):
                continue

            rel_parts = resolved_entry.relative_to(resolved_root).parts
            if ".git" in rel_parts or "node_modules" in rel_parts:
                continue

            arcname = "app/" + "/".join(rel_parts)
            info = tar.gettarinfo(str(resolved_entry), arcname=arcname)
            info.uid = 1000
            info.gid = 1000

            if resolved_entry.is_dir():
                info.mode = 0o755
                tar.addfile(info)
            elif resolved_entry.is_file():
                info.mode = 0o644
                with resolved_entry.open("rb") as file_obj:
                    tar.addfile(info, file_obj)

    buffer.seek(0)
    return buffer


def _summarize_build_error(exc: BuildError) -> str:
    lines: list[str] = []
    for entry in getattr(exc, "build_log", []) or []:
        if isinstance(entry, dict):
            msg = entry.get("error") or entry.get("stream")
            if isinstance(msg, str) and msg.strip():
                lines.append(msg.strip())
    tail = "\n".join(lines[-15:]) if lines else str(exc)
    if len(tail) > _MAX_BUILD_LOG_CHARS:
        tail = tail[-_MAX_BUILD_LOG_CHARS:]
    return tail


def ensure_application_image(
    *,
    application_id: str,
    build_id: str,
    workspace_dir: Path,
    build_config: BuildConfiguration,
    existing_tag: Optional[str] = None,
) -> PersistentImageResult:
    """Build or verify a persistent Docker image for a successfully built application."""
    image_tag = existing_tag or build_image_tag(application_id, build_id)
    dockerfile_content = _generate_dockerfile(build_config)

    client: Optional[docker.DockerClient] = None
    context_buffer: Optional[io.BytesIO] = None
    try:
        client = docker.from_env()
        client.ping()
    except DockerException as exc:
        if client is not None:
            client.close()
        raise ImageManagementError(
            "Docker daemon is unavailable or not running. Start Docker Desktop before deploying."
        ) from exc

    try:
        try:
            client.images.get(image_tag)
            return PersistentImageResult(image_tag=image_tag, reused=True)
        except ImageNotFound:
            pass

        context_buffer = _build_context_tar(workspace_dir, dockerfile_content)
        client.images.build(
            fileobj=context_buffer,
            custom_context=True,
            tag=image_tag,
            rm=True,
            forcerm=True,
            labels={
                "autohealcloud.managed": "true",
                "autohealcloud.application_id": application_id,
                "autohealcloud.build_id": build_id,
            },
        )
        return PersistentImageResult(image_tag=image_tag, reused=False)
    except BuildError as exc:
        summary = _summarize_build_error(exc)
        raise ImageManagementError(f"Failed to create application Docker image: {summary}") from exc
    except (APIError, DockerException) as exc:
        raise ImageManagementError(f"Docker image build error: {exc}") from exc
    finally:
        if context_buffer is not None:
            context_buffer.close()
        if client is not None:
            client.close()
