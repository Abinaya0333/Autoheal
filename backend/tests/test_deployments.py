import asyncio
import json
import subprocess
import uuid
from pathlib import Path
from typing import Generator
from unittest.mock import MagicMock, patch

import docker
import httpx
import pytest
from docker.errors import DockerException, ImageNotFound, NotFound
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

import app.models  # noqa: F401
from app.core.config import Settings, get_settings
from app.core.database import Base, get_db, reset_db_state
from app.main import create_app
from app.models.application import Application
from app.models.build import Build, BuildStatus
from app.models.deployment import Deployment, DeploymentStatus


def _docker_daemon_available() -> bool:
    client = None
    try:
        client = docker.from_env()
        client.ping()
        return True
    except DockerException:
        return False
    finally:
        if client is not None:
            client.close()


@pytest.fixture()
def deploy_test_env(tmp_path: Path):
    """Isolated FastAPI app, SQLite DB, workspace root, and nginx generated dir."""
    db_file = tmp_path / "test_stage3.db"
    workspace_dir = tmp_path / "workspaces"
    nginx_dir = tmp_path / "nginx_generated"
    workspace_dir.mkdir(parents=True, exist_ok=True)
    nginx_dir.mkdir(parents=True, exist_ok=True)

    engine = create_engine(
        f"sqlite:///{db_file}",
        connect_args={"check_same_thread": False},
        future=True,
    )
    TestingSessionLocal = sessionmaker(
        bind=engine,
        autocommit=False,
        autoflush=False,
        class_=Session,
    )
    Base.metadata.create_all(bind=engine)

    test_settings = Settings(
        workspace_root=str(workspace_dir),
        nginx_generated_dir=str(nginx_dir),
        git_timeout_seconds=30,
        build_timeout_seconds=60,
        deploy_port_min=18500,
        deploy_port_max=18599,
        database_url=f"sqlite:///{db_file}",
    )

    app = create_app()

    def override_get_db() -> Generator[Session, None, None]:
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    def seed_app_and_build(
        *,
        app_name: str,
        files: dict[str, str],
        build_status: str = BuildStatus.SUCCESS.value,
    ) -> tuple[str, str]:
        app_id = str(uuid.uuid4())
        build_id = str(uuid.uuid4())
        repo_dir = workspace_dir / app_id
        repo_dir.mkdir(parents=True, exist_ok=True)

        for rel_path, content in files.items():
            target = repo_dir / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        subprocess.run(["git", "init", "-q"], cwd=repo_dir, check=True)

        db = TestingSessionLocal()
        try:
            db.add(
                Application(
                    id=app_id,
                    application_name=app_name,
                    repository_url=f"https://github.com/test-org/{app_name}",
                    repository_name=app_name,
                    repository_owner="test-org",
                    branch_name="main",
                    status="READY",
                )
            )
            db.add(
                Build(
                    build_id=build_id,
                    application_id=app_id,
                    detected_framework="nodejs",
                    package_manager="npm",
                    build_status=build_status,
                )
            )
            db.commit()
        finally:
            db.close()

        return app_id, build_id

    try:
        yield app, TestingSessionLocal, nginx_dir, seed_app_and_build
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        reset_db_state()


async def _request(app, method: str, path: str, **kwargs) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        return await client.request(method, path, **kwargs)


def _node_http_app_files(crash_on_start: bool = False) -> dict[str, str]:
    server_js = (
        "console.error('Simulated startup crash'); process.exit(1);\n"
        if crash_on_start
        else (
            "const http = require('http');\n"
            "const port = Number(process.env.PORT || 8080);\n"
            "const server = http.createServer((req, res) => {\n"
            "  res.writeHead(200, { 'Content-Type': 'application/json' });\n"
            "  res.end(JSON.stringify({ ok: true, path: req.url }));\n"
            "});\n"
            "server.listen(port, '0.0.0.0', () => console.log('listening on ' + port));\n"
        )
    )
    return {
        "package.json": json.dumps(
            {
                "name": "node-http-demo",
                "version": "1.0.0",
                "scripts": {"start": "node server.js"},
                "dependencies": {},
            }
        ),
        "package-lock.json": json.dumps(
            {
                "name": "node-http-demo",
                "version": "1.0.0",
                "lockfileVersion": 3,
                "packages": {"": {"name": "node-http-demo", "version": "1.0.0"}},
            }
        ),
        "server.js": server_js,
    }


def test_failed_build_deployment_is_rejected(deploy_test_env) -> None:
    app, _, _, seed_app_and_build = deploy_test_env
    app_id, build_id = seed_app_and_build(
        app_name="failed-build-app",
        files=_node_http_app_files(),
        build_status=BuildStatus.FAILED.value,
    )

    resp = asyncio.run(
        _request(
            app,
            "POST",
            f"/api/applications/{app_id}/deploy",
            json={"build_id": build_id},
        )
    )
    assert resp.status_code == 400
    assert "Only SUCCESS builds can be deployed" in resp.json()["error"]["message"]

    # Also rejected when build_id is omitted and latest build failed
    resp_latest = asyncio.run(_request(app, "POST", f"/api/applications/{app_id}/deploy"))
    assert resp_latest.status_code == 400


def test_invalid_application_and_deployment_ids(deploy_test_env) -> None:
    app, _, _, _ = deploy_test_env
    bad_id = "not-a-uuid"
    missing_id = str(uuid.uuid4())

    assert asyncio.run(_request(app, "POST", f"/api/applications/{bad_id}/deploy")).status_code == 400
    assert asyncio.run(_request(app, "GET", f"/api/applications/{bad_id}/deployments")).status_code == 400
    assert asyncio.run(_request(app, "GET", f"/api/deployments/{bad_id}")).status_code == 400
    assert asyncio.run(_request(app, "POST", f"/api/deployments/{bad_id}/stop")).status_code == 400
    assert asyncio.run(_request(app, "POST", f"/api/deployments/{bad_id}/restart")).status_code == 400
    assert asyncio.run(_request(app, "DELETE", f"/api/deployments/{bad_id}")).status_code == 400
    assert asyncio.run(_request(app, "GET", f"/apps/{bad_id}/")).status_code == 400

    assert asyncio.run(_request(app, "POST", f"/api/applications/{missing_id}/deploy")).status_code == 404
    assert asyncio.run(_request(app, "GET", f"/api/applications/{missing_id}/deployments")).status_code == 404
    assert asyncio.run(_request(app, "GET", f"/api/deployments/{missing_id}")).status_code == 404
    assert asyncio.run(_request(app, "POST", f"/api/deployments/{missing_id}/stop")).status_code == 404
    assert asyncio.run(_request(app, "POST", f"/api/deployments/{missing_id}/restart")).status_code == 404
    assert asyncio.run(_request(app, "DELETE", f"/api/deployments/{missing_id}")).status_code == 404
    assert asyncio.run(_request(app, "GET", f"/apps/{missing_id}/")).status_code == 404


def test_unauthorized_operations_and_port_guard(deploy_test_env) -> None:
    app, SessionLocal, _, seed_app_and_build = deploy_test_env
    app_a, build_a = seed_app_and_build(app_name="app-a", files=_node_http_app_files())
    app_b, _ = seed_app_and_build(app_name="app-b", files=_node_http_app_files())

    # Cross-application build_id rejected
    cross_resp = asyncio.run(
        _request(
            app,
            "POST",
            f"/api/applications/{app_b}/deploy",
            json={"build_id": build_a},
        )
    )
    assert cross_resp.status_code == 404

    # Seed a deployment pointing to an out-of-range internal port (e.g. Postgres 5432) -> proxy blocks 403
    dep_id = str(uuid.uuid4())
    db = SessionLocal()
    try:
        db.add(
            Deployment(
                deployment_id=dep_id,
                application_id=app_a,
                build_id=build_a,
                deployment_status=DeploymentStatus.RUNNING.value,
                assigned_port=5432,
                container_name="forged-port",
            )
        )
        db.commit()
    finally:
        db.close()

    ssrf_resp = asyncio.run(_request(app, "GET", f"/apps/{dep_id}/"))
    assert ssrf_resp.status_code == 403

    # Stopping an already STOPPED deployment is rejected
    stopped_id = str(uuid.uuid4())
    db = SessionLocal()
    try:
        db.add(
            Deployment(
                deployment_id=stopped_id,
                application_id=app_b,
                build_id=build_a,
                deployment_status=DeploymentStatus.STOPPED.value,
                assigned_port=18501,
            )
        )
        db.commit()
    finally:
        db.close()

    stop_again = asyncio.run(_request(app, "POST", f"/api/deployments/{stopped_id}/stop"))
    assert stop_again.status_code == 400


def test_container_start_failure_mocked_docker_records_failed_and_cleans_up(deploy_test_env) -> None:
    app, SessionLocal, _, seed_app_and_build = deploy_test_env
    app_id, build_id = seed_app_and_build(
        app_name="crash-mock-app",
        files=_node_http_app_files(crash_on_start=True),
    )

    mock_container = MagicMock()
    mock_container.id = "deadbeef123456"
    mock_container.status = "exited"
    mock_container.logs.return_value = b"Simulated startup crash\n"

    mock_client = MagicMock()
    mock_client.networks.list.return_value = [MagicMock()]
    mock_client.containers.create.return_value = mock_container

    with (
        patch("app.services.deployment_service.ensure_application_image") as mock_img,
        patch("app.services.deployment_service.docker.from_env", return_value=mock_client),
    ):
        mock_img.return_value = MagicMock(image_tag="autohealcloud/test:crash", reused=False)
        resp = asyncio.run(
            _request(
                app,
                "POST",
                f"/api/applications/{app_id}/deploy",
                json={"build_id": build_id},
            )
        )

    assert resp.status_code == 201
    data = resp.json()
    assert data["deployment_status"] == "FAILED"
    assert "Simulated startup crash" in data["deployment_error_summary"]
    mock_container.remove.assert_called_once_with(force=True)

    # Confirm DB persistence
    db = SessionLocal()
    try:
        persisted = db.get(Deployment, data["deployment_id"])
        assert persisted is not None
        assert persisted.deployment_status == "FAILED"
    finally:
        db.close()


@pytest.mark.skipif(
    not _docker_daemon_available(),
    reason="Docker daemon is not running on this host; live deployment test requires Docker Desktop.",
)
def test_live_docker_deployment_lifecycle_security_and_cleanup(deploy_test_env) -> None:
    """Real end-to-end Docker image build, hardened container deployment, proxy access, stop, restart, and cleanup."""
    app, SessionLocal, nginx_dir, seed_app_and_build = deploy_test_env
    app_id, build_id = seed_app_and_build(
        app_name="live-node-service",
        files=_node_http_app_files(crash_on_start=False),
    )

    created_deployment_id = None
    expected_image_tag = f"autohealcloud/app-{app_id.replace('-', '')[:12]}:{build_id.replace('-', '')[:12]}"

    try:
        # 1. Successful deployment
        deploy_resp = asyncio.run(
            _request(
                app,
                "POST",
                f"/api/applications/{app_id}/deploy",
                json={"build_id": build_id},
            )
        )
        assert deploy_resp.status_code == 201, deploy_resp.text
        dep = deploy_resp.json()
        created_deployment_id = dep["deployment_id"]
        assert dep["deployment_status"] == "RUNNING"
        assert dep["container_id"]
        assert dep["container_name"]
        assert 18500 <= dep["assigned_port"] <= 18599
        assert dep["application_url"].endswith(f"/apps/{created_deployment_id}/")

        # 2. Verify Docker container security configuration directly on live container
        client = docker.from_env()
        try:
            container = client.containers.get(dep["container_id"])
            host_cfg = container.attrs["HostConfig"]
            cfg = container.attrs["Config"]
            assert host_cfg["Privileged"] is False
            assert host_cfg["CapDrop"] == ["ALL"]
            assert "no-new-privileges:true" in (host_cfg.get("SecurityOpt") or [])
            assert cfg["User"] == "1000:1000"
            assert not host_cfg.get("Binds")
            assert host_cfg["Memory"] > 0
            assert host_cfg["NanoCpus"] > 0
            assert host_cfg["PidsLimit"] > 0
            port_bindings = host_cfg["PortBindings"]["8080/tcp"]
            assert port_bindings[0]["HostIp"] == "127.0.0.1"
        finally:
            client.close()

        # 3. Verify live HTTP access through FastAPI reverse-proxy gateway & Nginx snippet
        proxy_resp = asyncio.run(_request(app, "GET", f"/apps/{created_deployment_id}/hello"))
        assert proxy_resp.status_code == 200
        assert proxy_resp.json()["ok"] is True
        assert proxy_resp.json()["path"] == "/hello"

        nginx_conf = (nginx_dir / "apps.conf").read_text(encoding="utf-8")
        assert f"/apps/{created_deployment_id}/" in nginx_conf

        # 4. Duplicate active deployment rejected (409)
        dup_resp = asyncio.run(
            _request(
                app,
                "POST",
                f"/api/applications/{app_id}/deploy",
                json={"build_id": build_id},
            )
        )
        assert dup_resp.status_code == 409

        # 5. Deployment history retrieval & DB persistence
        hist_resp = asyncio.run(_request(app, "GET", f"/api/applications/{app_id}/deployments"))
        assert hist_resp.status_code == 200
        assert hist_resp.json()["total"] == 1

        detail_resp = asyncio.run(_request(app, "GET", f"/api/deployments/{created_deployment_id}"))
        assert detail_resp.status_code == 200
        assert detail_resp.json()["deployment_status"] == "RUNNING"

        # 6. Stop container -> STOPPED & inaccessible via proxy
        stop_resp = asyncio.run(_request(app, "POST", f"/api/deployments/{created_deployment_id}/stop"))
        assert stop_resp.status_code == 200
        assert stop_resp.json()["deployment_status"] == "STOPPED"
        assert stop_resp.json()["stopped_at"] is not None

        stopped_proxy = asyncio.run(_request(app, "GET", f"/apps/{created_deployment_id}/"))
        assert stopped_proxy.status_code == 503
        assert f"/apps/{created_deployment_id}/" not in (nginx_dir / "apps.conf").read_text(encoding="utf-8")

        # 7. Restart container -> RUNNING & accessible again
        restart_resp = asyncio.run(_request(app, "POST", f"/api/deployments/{created_deployment_id}/restart"))
        assert restart_resp.status_code == 200
        assert restart_resp.json()["deployment_status"] == "RUNNING"

        restarted_proxy = asyncio.run(_request(app, "GET", f"/apps/{created_deployment_id}/"))
        assert restarted_proxy.status_code == 200
        assert restarted_proxy.json()["ok"] is True

        # 8. Delete deployment -> removes container and DB record
        del_resp = asyncio.run(_request(app, "DELETE", f"/api/deployments/{created_deployment_id}"))
        assert del_resp.status_code == 200
        assert del_resp.json()["deleted"] is True

        db = SessionLocal()
        try:
            assert db.get(Deployment, created_deployment_id) is None
        finally:
            db.close()

        client = docker.from_env()
        try:
            with pytest.raises(NotFound):
                client.containers.get(dep["container_id"])
        finally:
            client.close()
        created_deployment_id = None
    finally:
        # Ensure clean removal of any leftover test container/image
        client = docker.from_env()
        try:
            if created_deployment_id:
                for c in client.containers.list(
                    all=True,
                    filters={"label": f"autohealcloud.deployment_id={created_deployment_id}"},
                ):
                    c.remove(force=True)
            try:
                client.images.remove(expected_image_tag, force=True)
            except ImageNotFound:
                pass
        finally:
            client.close()
