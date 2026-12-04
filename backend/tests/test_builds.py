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
from docker.errors import DockerException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

import app.models  # noqa: F401
from app.core.config import Settings, get_settings
from app.core.database import Base, get_db, reset_db_state
from app.main import create_app
from app.models.application import Application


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
def build_test_env(tmp_path: Path):
    """Create an isolated app, SQLite DB, and workspace root for Stage 2 build tests."""
    db_file = tmp_path / "test_stage2.db"
    workspace_dir = tmp_path / "workspaces"
    workspace_dir.mkdir(parents=True, exist_ok=True)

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
        git_timeout_seconds=30,
        build_timeout_seconds=60,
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

    def create_registered_app(
        *,
        app_name: str,
        files: dict[str, str],
        branch: str = "main",
    ) -> str:
        app_id = str(uuid.uuid4())
        repo_dir = workspace_dir / app_id
        repo_dir.mkdir(parents=True, exist_ok=True)

        for rel_path, content in files.items():
            target = repo_dir / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        subprocess.run(["git", "init", "-q"], cwd=repo_dir, check=True)

        db = TestingSessionLocal()
        try:
            record = Application(
                id=app_id,
                application_name=app_name,
                repository_url=f"https://github.com/test-org/{app_name}",
                repository_name=app_name,
                repository_owner="test-org",
                branch_name=branch,
                status="READY",
            )
            db.add(record)
            db.commit()
        finally:
            db.close()

        return app_id

    try:
        yield app, workspace_dir, create_registered_app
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


def test_detect_nodejs_repository_variants(build_test_env) -> None:
    app, _, create_registered_app = build_test_env

    # Node.js + npm + build script
    npm_id = create_registered_app(
        app_name="node-vite-app",
        files={
            "package.json": json.dumps(
                {
                    "name": "node-vite-app",
                    "version": "1.0.0",
                    "scripts": {"build": "vite build"},
                    "dependencies": {"react": "^18.3.1"},
                    "devDependencies": {"vite": "^6.0.0"},
                }
            ),
            "package-lock.json": '{"name": "node-vite-app", "lockfileVersion": 3}',
        },
    )
    resp = asyncio.run(_request(app, "POST", f"/api/applications/{npm_id}/inspect"))
    assert resp.status_code == 200
    data = resp.json()
    assert data["supported"] is True
    assert data["detected_framework"] == "nodejs"
    assert data["package_manager"] == "npm"
    assert data["requires_build_step"] is True
    assert data["build_command"] == "npm run build"
    assert "package-lock.json" in data["detected_files"]
    assert "Vite" in data["metadata"]["detected_stack"]

    # Node.js + pnpm without separate build script
    pnpm_id = create_registered_app(
        app_name="node-api-service",
        files={
            "package.json": json.dumps(
                {
                    "name": "node-api-service",
                    "scripts": {"start": "node index.js"},
                    "dependencies": {"express": "^4.21.0"},
                }
            ),
            "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        },
    )
    pnpm_resp = asyncio.run(_request(app, "POST", f"/api/applications/{pnpm_id}/inspect"))
    assert pnpm_resp.status_code == 200
    pnpm_data = pnpm_resp.json()
    assert pnpm_data["supported"] is True
    assert pnpm_data["detected_framework"] == "nodejs"
    assert pnpm_data["package_manager"] == "pnpm"
    assert pnpm_data["requires_build_step"] is False
    assert pnpm_data["build_command"] is None


def test_detect_python_repository_variants(build_test_env) -> None:
    app, _, create_registered_app = build_test_env

    # requirements.txt
    req_id = create_registered_app(
        app_name="python-fastapi-app",
        files={
            "requirements.txt": "fastapi==0.115.6\nuvicorn==0.34.0\n",
            "main.py": "print('hello')\n",
        },
    )
    resp = asyncio.run(_request(app, "POST", f"/api/applications/{req_id}/inspect"))
    assert resp.status_code == 200
    data = resp.json()
    assert data["supported"] is True
    assert data["detected_framework"] == "python"
    assert data["package_manager"] == "pip"
    assert data["install_command"] == "pip install --no-cache-dir -r requirements.txt"
    assert "FastAPI" in data["metadata"]["detected_stack"]

    # PEP 621 pyproject.toml
    pyproj_id = create_registered_app(
        app_name="python-pyproject-app",
        files={
            "pyproject.toml": (
                '[project]\nname = "sample-py"\nversion = "0.1.0"\n'
                'dependencies = ["flask>=3.0"]\n'
            ),
        },
    )
    pyproj_resp = asyncio.run(_request(app, "POST", f"/api/applications/{pyproj_id}/inspect"))
    assert pyproj_resp.status_code == 200
    pyproj_data = pyproj_resp.json()
    assert pyproj_data["supported"] is True
    assert pyproj_data["detected_framework"] == "python"
    assert pyproj_data["package_manager"] == "pip"


def test_detect_unsupported_repositories(build_test_env) -> None:
    app, _, create_registered_app = build_test_env

    static_id = create_registered_app(
        app_name="static-html",
        files={"index.html": "<h1>Hello</h1>"},
    )
    static_resp = asyncio.run(_request(app, "POST", f"/api/applications/{static_id}/inspect"))
    assert static_resp.status_code == 200
    assert static_resp.json()["supported"] is False
    assert static_resp.json()["detected_framework"] == "unsupported"
    assert len(static_resp.json()["errors"]) >= 1

    dockerfile_id = create_registered_app(
        app_name="dockerfile-only",
        files={"Dockerfile": "FROM alpine:3.20\n"},
    )
    df_resp = asyncio.run(_request(app, "POST", f"/api/applications/{dockerfile_id}/inspect"))
    assert df_resp.status_code == 200
    assert df_resp.json()["supported"] is False
    assert "Dockerfile" in df_resp.json()["detected_files"]


def test_detect_missing_dependency_configuration(build_test_env) -> None:
    app, _, create_registered_app = build_test_env

    empty_node_id = create_registered_app(
        app_name="empty-node",
        files={"package.json": json.dumps({"name": "empty-node", "version": "1.0.0"})},
    )
    node_resp = asyncio.run(_request(app, "POST", f"/api/applications/{empty_node_id}/inspect"))
    assert node_resp.status_code == 200
    assert node_resp.json()["supported"] is False
    assert "Missing dependency configuration" in node_resp.json()["errors"][0]

    empty_py_id = create_registered_app(
        app_name="empty-python",
        files={"requirements.txt": "# only comments\n\n"},
    )
    py_resp = asyncio.run(_request(app, "POST", f"/api/applications/{empty_py_id}/inspect"))
    assert py_resp.status_code == 200
    assert py_resp.json()["supported"] is False
    assert "Missing dependency configuration" in py_resp.json()["errors"][0]


def test_invalid_and_missing_application_and_build_ids(build_test_env) -> None:
    app, _, _ = build_test_env

    bad_id = "not-a-uuid"
    missing_id = str(uuid.uuid4())

    assert asyncio.run(_request(app, "POST", f"/api/applications/{bad_id}/inspect")).status_code == 400
    assert asyncio.run(_request(app, "POST", f"/api/applications/{bad_id}/build")).status_code == 400
    assert asyncio.run(_request(app, "GET", f"/api/applications/{bad_id}/builds")).status_code == 400
    assert asyncio.run(_request(app, "GET", f"/api/builds/{bad_id}")).status_code == 400

    assert asyncio.run(_request(app, "POST", f"/api/applications/{missing_id}/inspect")).status_code == 404
    assert asyncio.run(_request(app, "POST", f"/api/applications/{missing_id}/build")).status_code == 404
    assert asyncio.run(_request(app, "GET", f"/api/applications/{missing_id}/builds")).status_code == 404
    assert asyncio.run(_request(app, "GET", f"/api/builds/{missing_id}")).status_code == 404


def test_build_record_creation_failed_for_unsupported_and_history_retrieval(build_test_env) -> None:
    app, _, create_registered_app = build_test_env
    unsupported_id = create_registered_app(
        app_name="unsupported-repo",
        files={"README.md": "# No manifest"},
    )

    # Empty build history initially
    empty_hist = asyncio.run(_request(app, "GET", f"/api/applications/{unsupported_id}/builds"))
    assert empty_hist.status_code == 200
    assert empty_hist.json() == {"application_id": unsupported_id, "items": [], "total": 0}

    # Trigger build on unsupported repo -> creates FAILED build record with summary
    build_resp = asyncio.run(_request(app, "POST", f"/api/applications/{unsupported_id}/build"))
    assert build_resp.status_code == 201
    build_data = build_resp.json()
    assert build_data["application_id"] == unsupported_id
    assert build_data["detected_framework"] == "unsupported"
    assert build_data["build_status"] == "FAILED"
    assert build_data["build_started_at"] is not None
    assert build_data["build_completed_at"] is not None
    assert "Unsupported repository" in build_data["build_error_summary"]

    # Retrieve via GET /api/applications/{id}/builds and GET /api/builds/{build_id}
    hist_resp = asyncio.run(_request(app, "GET", f"/api/applications/{unsupported_id}/builds"))
    assert hist_resp.status_code == 200
    assert hist_resp.json()["total"] == 1
    assert hist_resp.json()["items"][0]["build_id"] == build_data["build_id"]

    single_resp = asyncio.run(_request(app, "GET", f"/api/builds/{build_data['build_id']}"))
    assert single_resp.status_code == 200
    assert single_resp.json()["build_status"] == "FAILED"


def test_isolated_build_security_controls_and_cleanup_with_mocked_docker_sdk(build_test_env) -> None:
    """Verify Docker SDK container security flags and temporary container cleanup on success and failure."""
    app, _, create_registered_app = build_test_env
    app_id = create_registered_app(
        app_name="node-sample",
        files={
            "package.json": json.dumps(
                {
                    "name": "node-sample",
                    "scripts": {"build": "echo ok"},
                    "dependencies": {"lodash": "^4.17.21"},
                }
            ),
            "package-lock.json": '{"name": "node-sample", "lockfileVersion": 3}',
        },
    )

    mock_container = MagicMock()
    mock_container.wait.return_value = {"StatusCode": 0}
    mock_client = MagicMock()
    mock_client.containers.create.return_value = mock_container

    with patch("app.services.docker_builder.docker.from_env", return_value=mock_client):
        success_resp = asyncio.run(_request(app, "POST", f"/api/applications/{app_id}/build"))

    assert success_resp.status_code == 201
    success_data = success_resp.json()
    assert success_data["build_status"] == "SUCCESS"
    assert success_data["detected_framework"] == "nodejs"
    assert success_data["package_manager"] == "npm"
    assert success_data["build_error_summary"] is None

    # Verify hardened container creation arguments and cleanup
    create_kwargs = mock_client.containers.create.call_args.kwargs
    assert create_kwargs["privileged"] is False
    assert create_kwargs["cap_drop"] == ["ALL"]
    assert create_kwargs["security_opt"] == ["no-new-privileges:true"]
    assert create_kwargs["user"] == "1000:1000"
    assert create_kwargs["network_mode"] == "bridge"
    assert "volumes" not in create_kwargs
    mock_container.put_archive.assert_called_once()
    mock_container.remove.assert_called_once_with(force=True)

    # Now verify failed container build records error summary and still cleans up container
    mock_container_fail = MagicMock()
    mock_container_fail.wait.return_value = {"StatusCode": 2}
    mock_container_fail.logs.return_value = b"npm ERR! missing dependency\n"
    mock_client.containers.create.reset_mock()
    mock_client.containers.create.return_value = mock_container_fail

    with patch("app.services.docker_builder.docker.from_env", return_value=mock_client):
        fail_resp = asyncio.run(_request(app, "POST", f"/api/applications/{app_id}/build"))

    assert fail_resp.status_code == 201
    fail_data = fail_resp.json()
    assert fail_data["build_status"] == "FAILED"
    assert "exit code 2" in fail_data["build_error_summary"]
    assert "missing dependency" in fail_data["build_error_summary"]
    mock_container_fail.remove.assert_called_once_with(force=True)


@pytest.mark.skipif(
    not _docker_daemon_available(),
    reason="Docker daemon is not running on this host; live container build requires Docker Desktop.",
)
def test_live_docker_container_build_and_cleanup(build_test_env) -> None:
    """Real end-to-end Docker container build test executed only when Docker daemon is running."""
    app, _, create_registered_app = build_test_env
    app_id = create_registered_app(
        app_name="live-node-build",
        files={
            "package.json": json.dumps(
                {
                    "name": "live-node-build",
                    "version": "1.0.0",
                    "scripts": {"build": "node -e \"console.log('built')\""},
                    "dependencies": {},
                }
            ),
            "package-lock.json": json.dumps(
                {
                    "name": "live-node-build",
                    "version": "1.0.0",
                    "lockfileVersion": 3,
                    "packages": {"": {"name": "live-node-build", "version": "1.0.0"}},
                }
            ),
        },
    )

    resp = asyncio.run(_request(app, "POST", f"/api/applications/{app_id}/build"))
    assert resp.status_code == 201
    data = resp.json()
    assert data["build_status"] == "SUCCESS"

    # Verify temporary build container was cleaned up
    client = docker.from_env()
    try:
        remaining = client.containers.list(
            all=True,
            filters={"label": f"autohealcloud.build_id={data['build_id']}"},
        )
        assert remaining == []
    finally:
        client.close()
