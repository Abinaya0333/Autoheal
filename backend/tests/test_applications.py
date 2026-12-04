import asyncio
from pathlib import Path
from typing import Generator

import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

import app.models  # noqa: F401
from app.core.config import Settings, get_settings
from app.core.database import Base, get_db, reset_db_state
from app.main import create_app

PUBLIC_TEST_REPO = "https://github.com/octocat/Hello-World"
NONEXISTENT_TEST_REPO = "https://github.com/octocat/nonexistent-autohealcloud-repo-99999"


@pytest.fixture()
def isolated_app(tmp_path: Path):
    """Create a FastAPI app wired to an isolated temporary database and workspace root."""
    db_file = tmp_path / "test_autohealcloud.db"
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
        git_timeout_seconds=45,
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

    try:
        yield app, workspace_dir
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


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://github.com/octocat/Hello-World",
        "git@github.com:octocat/Hello-World.git",
        "ssh://github.com/octocat/Hello-World.git",
        "file:///C:/Users/test/repo",
        "https://gitlab.com/octocat/Hello-World",
        "https://user:secret@github.com/octocat/Hello-World",
        "https://github.com/octocat",
        "https://github.com/octocat/Hello-World/tree/main",
        "https://github.com/../etc/passwd",
        "not-a-url",
    ],
)
def test_invalid_repository_urls_rejected(isolated_app, bad_url: str) -> None:
    app, _ = isolated_app
    resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications/validate",
            json={"repository_url": bad_url},
        )
    )
    assert resp.status_code == 400
    body = resp.json()
    assert body["error"]["type"] == "http_error"


def test_validate_valid_public_github_repo(isolated_app) -> None:
    app, _ = isolated_app
    resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications/validate",
            json={"repository_url": f"{PUBLIC_TEST_REPO}.git"},
        )
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["valid"] is True
    assert data["accessible"] is True
    assert data["repository_url"] == PUBLIC_TEST_REPO
    assert data["repository_owner"] == "octocat"
    assert data["repository_name"] == "Hello-World"
    assert data["default_branch"] == "master"


def test_validate_nonexistent_repository_returns_404(isolated_app) -> None:
    app, _ = isolated_app
    resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications/validate",
            json={"repository_url": NONEXISTENT_TEST_REPO},
        )
    )
    assert resp.status_code == 404
    assert resp.json()["error"]["type"] == "http_error"


def test_validate_and_clone_invalid_branch_returns_404(isolated_app) -> None:
    app, workspace_dir = isolated_app
    bad_branch = "nonexistent-branch-autohealcloud-xyz"

    val_resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications/validate",
            json={"repository_url": PUBLIC_TEST_REPO, "branch_name": bad_branch},
        )
    )
    assert val_resp.status_code == 404

    clone_resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications/clone",
            json={"repository_url": PUBLIC_TEST_REPO, "branch_name": bad_branch},
        )
    )
    assert clone_resp.status_code == 404
    # Ensure no partial workspace directory remains after failed clone
    assert list(workspace_dir.iterdir()) == []


def test_clone_register_list_details_and_duplicate_prevention(isolated_app) -> None:
    app, workspace_dir = isolated_app

    # 1. Empty state listing
    empty_resp = asyncio.run(_request(app, "GET", "/api/applications"))
    assert empty_resp.status_code == 200
    assert empty_resp.json() == {"items": [], "total": 0}

    # 2. Clone public repository
    clone_resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications/clone",
            json={"repository_url": PUBLIC_TEST_REPO},
        )
    )
    assert clone_resp.status_code == 200, clone_resp.text
    cloned = clone_resp.json()
    app_id = cloned["application_id"]
    assert cloned["cloned"] is True
    assert cloned["repository_owner"] == "octocat"
    assert cloned["repository_name"] == "Hello-World"
    assert cloned["branch_name"] == "master"
    assert str(workspace_dir) not in clone_resp.text

    cloned_path = workspace_dir / app_id
    assert cloned_path.is_dir()
    assert (cloned_path / ".git").is_dir()

    # 3. Register cloned application
    reg_resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications",
            json={
                "application_id": app_id,
                "repository_url": cloned["repository_url"],
                "branch_name": cloned["branch_name"],
                "application_name": "hello-world-demo",
            },
        )
    )
    assert reg_resp.status_code == 201, reg_resp.text
    created = reg_resp.json()
    assert created["id"] == app_id
    assert created["application_name"] == "hello-world-demo"
    assert created["status"] == "READY"
    assert created["repository_owner"] == "octocat"
    assert created["repository_name"] == "Hello-World"
    assert created["branch_name"] == "master"

    # 4. List applications returns registered record
    list_resp = asyncio.run(_request(app, "GET", "/api/applications"))
    assert list_resp.status_code == 200
    listed = list_resp.json()
    assert listed["total"] == 1
    assert len(listed["items"]) == 1
    assert listed["items"][0]["id"] == app_id

    # 5. Get application details by ID
    detail_resp = asyncio.run(_request(app, "GET", f"/api/applications/{app_id}"))
    assert detail_resp.status_code == 200
    assert detail_resp.json()["id"] == app_id
    assert detail_resp.json()["status"] == "READY"

    # 6. Duplicate registration blocked with 409 Conflict
    dup_resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications",
            json={
                "application_id": app_id,
                "repository_url": cloned["repository_url"],
                "branch_name": cloned["branch_name"],
            },
        )
    )
    assert dup_resp.status_code == 409


def test_register_requires_existing_cloned_workspace(isolated_app) -> None:
    app, _ = isolated_app
    resp = asyncio.run(
        _request(
            app,
            "POST",
            "/api/applications",
            json={
                "application_id": "11111111-1111-4111-8111-111111111111",
                "repository_url": PUBLIC_TEST_REPO,
                "branch_name": "master",
            },
        )
    )
    assert resp.status_code == 400


def test_unconfigured_database_returns_structured_503() -> None:
    reset_db_state()
    app = create_app()
    resp = asyncio.run(_request(app, "GET", "/api/applications"))
    assert resp.status_code == 503
    assert resp.json()["error"]["type"] == "database_error"
