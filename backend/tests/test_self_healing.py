import asyncio
import json
import subprocess
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Generator
from unittest.mock import MagicMock, patch

import docker
import httpx
import pytest
from docker.errors import DockerException, ImageNotFound
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

import app.models  # noqa: F401
from app.core.config import Settings, get_settings
from app.core.database import Base, get_db, reset_db_state
from app.core.monitoring_security import rate_limiter
from app.main import create_app
from app.models.application import Application
from app.models.build import Build, BuildStatus
from app.models.deployment import Deployment, DeploymentStatus
from app.models.monitoring import Alert, HealthClassification
from app.models.self_healing import (
    RecoveryAction,
    RecoveryEvent,
    RecoveryEventStatus,
    RecoveryPolicy,
    RecoveryTriggerMode,
)
from app.services.monitoring_service import (
    ContainerTelemetrySnapshot,
    HttpHealthProbe,
    record_monitoring_sample,
)
from app.services.self_healing_service import (
    RecoveryConcurrencyError,
    evaluate_and_trigger_auto_recovery,
    execute_recovery,
    get_or_create_policy,
)

TEST_MONITORING_TOKEN = "stage5-secret-monitoring-token"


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
def healing_test_env(tmp_path: Path):
    rate_limiter.reset()
    db_file = tmp_path / "test_stage5.db"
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
        deploy_port_min=18700,
        deploy_port_max=18799,
        database_url=f"sqlite:///{db_file}",
        monitoring_api_token=TEST_MONITORING_TOKEN,
        monitoring_rate_limit_per_minute=200,
        monitoring_health_failure_confirmation_count=2,
        monitoring_sustained_breach_count=2,
        self_healing_default_enabled=True,
        self_healing_default_auto_recovery=True,
        self_healing_default_max_retries=3,
        self_healing_default_cooldown_seconds=30,
        self_healing_default_verification_timeout_seconds=2,
    )

    app = create_app()
    app.state.monitoring_session_factory = TestingSessionLocal

    def override_get_db() -> Generator[Session, None, None]:
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    def seed_deployment(
        *,
        app_name: str = "heal-app",
        deployment_status: str = DeploymentStatus.RUNNING.value,
        container_id: str | None = "managed-container-123",
        files: dict[str, str] | None = None,
    ) -> tuple[str, str, str]:
        app_id = str(uuid.uuid4())
        build_id = str(uuid.uuid4())
        dep_id = str(uuid.uuid4())

        if files:
            repo_dir = workspace_dir / app_id
            repo_dir.mkdir(parents=True, exist_ok=True)
            for rel, content in files.items():
                target = repo_dir / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8")
            subprocess.run(["git", "init", "-q"], cwd=repo_dir, check=True)

        db = TestingSessionLocal()
        try:
            db.add(
                Application(
                    id=app_id,
                    application_name=app_name,
                    repository_url=f"https://github.com/test-org/{app_name}-{app_id[:6]}",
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
                    build_status=BuildStatus.SUCCESS.value,
                )
            )
            db.add(
                Deployment(
                    deployment_id=dep_id,
                    application_id=app_id,
                    build_id=build_id,
                    container_id=container_id,
                    container_name=f"autohealcloud-app-{app_id[:8]}-{dep_id[:8]}",
                    deployment_status=deployment_status,
                    assigned_port=18701,
                    application_url=f"http://127.0.0.1:8000/apps/{dep_id}/",
                )
            )
            db.commit()
        finally:
            db.close()
        return app_id, build_id, dep_id

    try:
        yield app, TestingSessionLocal, test_settings, seed_deployment
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        reset_db_state()
        rate_limiter.reset()


async def _request(app, method: str, path: str, **kwargs) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        return await client.request(method, path, **kwargs)


def _healthy_snap() -> ContainerTelemetrySnapshot:
    return ContainerTelemetrySnapshot(
        docker_available=True,
        container_status="running",
        cpu_percent=12.0,
        memory_usage_bytes=64 * 1024 * 1024,
        memory_limit_bytes=256 * 1024 * 1024,
        memory_percent=25.0,
        network_rx_bytes=512,
        network_tx_bytes=512,
        uptime_seconds=60,
        restart_count=0,
        exit_code=0,
        docker_health_status="none",
        http_probe=HttpHealthProbe(ok=True, status_code=200, response_ms=5.0, error_code=None),
    )


def _http_down_snap() -> ContainerTelemetrySnapshot:
    return ContainerTelemetrySnapshot(
        docker_available=True,
        container_status="running",
        cpu_percent=10.0,
        memory_usage_bytes=64 * 1024 * 1024,
        memory_limit_bytes=256 * 1024 * 1024,
        memory_percent=25.0,
        network_rx_bytes=512,
        network_tx_bytes=512,
        uptime_seconds=65,
        restart_count=0,
        exit_code=0,
        docker_health_status="none",
        http_probe=HttpHealthProbe(ok=False, status_code=None, response_ms=None, error_code="CONNECTION_REFUSED"),
    )


def _stopped_snap() -> ContainerTelemetrySnapshot:
    return ContainerTelemetrySnapshot(
        docker_available=True,
        container_status="exited",
        cpu_percent=0.0,
        memory_usage_bytes=0,
        memory_limit_bytes=0,
        memory_percent=0.0,
        network_rx_bytes=0,
        network_tx_bytes=0,
        uptime_seconds=0,
        restart_count=0,
        exit_code=137,
        docker_health_status="none",
        http_probe=HttpHealthProbe(ok=False, status_code=None, response_ms=None, error_code="CONTAINER_STOPPED"),
    )


def test_healthy_and_single_transient_failure_do_not_trigger_recovery(healing_test_env) -> None:
    _, SessionLocal, test_settings, seed_deployment = healing_test_env
    _, _, dep_id = seed_deployment()

    db = SessionLocal()
    try:
        dep = db.get(Deployment, dep_id)
        # 1. Healthy sample -> no recovery
        record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=_healthy_snap())
        assert evaluate_and_trigger_auto_recovery(db, deployment_id=dep_id, settings=test_settings) is None

        # 2. Single transient HTTP failure (1/2) -> WARNING, does NOT trigger recovery
        _, hc_warn, _ = record_monitoring_sample(
            db, deployment=dep, settings=test_settings, snapshot=_http_down_snap()
        )
        assert hc_warn.health_classification == HealthClassification.WARNING.value
        assert evaluate_and_trigger_auto_recovery(db, deployment_id=dep_id, settings=test_settings) is None
    finally:
        db.close()


def test_confirmed_failure_triggers_managed_restart_and_verifies_recovered(healing_test_env) -> None:
    app, SessionLocal, test_settings, seed_deployment = healing_test_env
    app_id, _, dep_id = seed_deployment()
    headers = {"X-Monitoring-Token": TEST_MONITORING_TOKEN}

    mock_container = MagicMock()
    mock_container.labels = {
        "autohealcloud.managed": "true",
        "autohealcloud.deployment_id": dep_id,
    }
    mock_container.status = "running"

    mock_client = MagicMock()
    mock_client.containers.get.return_value = mock_container

    db = SessionLocal()
    try:
        dep = db.get(Deployment, dep_id)
        # Two consecutive HTTP failures -> confirmed CRITICAL + APP_UNAVAILABLE alert
        record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=_http_down_snap())
        _, hc_crit, alerts = record_monitoring_sample(
            db, deployment=dep, settings=test_settings, snapshot=_http_down_snap()
        )
        assert hc_crit.health_classification == HealthClassification.CRITICAL.value
        expected_alert_id = alerts[0].alert_id

        with (
            patch("app.services.self_healing_service.docker.from_env", return_value=mock_client),
            patch(
                "app.services.self_healing_service.record_monitoring_sample",
                wraps=record_monitoring_sample,
            ),
            patch(
                "app.services.monitoring_service.collect_deployment_snapshot",
                return_value=_healthy_snap(),
            ),
        ):
            event = evaluate_and_trigger_auto_recovery(db, deployment_id=dep_id, settings=test_settings)

        assert event is not None
        assert event.status == RecoveryEventStatus.RECOVERED.value
        assert event.recovery_action == RecoveryAction.RESTART_CONTAINER.value
        assert event.verification_result == "HEALTHY"
        assert event.deployment_id == dep_id
        assert event.alert_id == expected_alert_id
        assert event.attempt_number == 1
        mock_container.restart.assert_called_once_with(timeout=10)
    finally:
        db.close()

    # Verify history API persists and returns the recovery event with alert association
    hist_resp = asyncio.run(_request(app, "GET", f"/api/self-healing/events?deployment_id={dep_id}", headers=headers))
    assert hist_resp.status_code == 200
    body = hist_resp.json()
    assert body["total"] == 1
    assert body["summary"]["recovered"] == 1
    assert body["items"][0]["alert_id"] == expected_alert_id

    single_resp = asyncio.run(
        _request(app, "GET", f"/api/self-healing/events/{body['items'][0]['id']}", headers=headers)
    )
    assert single_resp.status_code == 200
    assert single_resp.json()["application_id"] == app_id


def test_ownership_verification_rejects_unmanaged_container(healing_test_env) -> None:
    _, SessionLocal, test_settings, seed_deployment = healing_test_env
    _, _, dep_id = seed_deployment()

    unmanaged_container = MagicMock()
    unmanaged_container.labels = {"autohealcloud.managed": "false", "autohealcloud.deployment_id": "other"}
    mock_client = MagicMock()
    mock_client.containers.get.return_value = unmanaged_container

    db = SessionLocal()
    try:
        with patch("app.services.self_healing_service.docker.from_env", return_value=mock_client):
            event = execute_recovery(
                db,
                deployment_id=dep_id,
                action=RecoveryAction.RESTART_CONTAINER.value,
                trigger_mode=RecoveryTriggerMode.MANUAL.value,
                failure_reason="Test ownership enforcement",
                settings=test_settings,
            )
        assert event.status == RecoveryEventStatus.FAILED.value
        assert "ownership verification failed" in event.error_message.lower()
        unmanaged_container.restart.assert_not_called()
    finally:
        db.close()


def test_failed_verification_marks_failed_and_docker_failure_handled(healing_test_env) -> None:
    _, SessionLocal, test_settings, seed_deployment = healing_test_env
    _, _, dep_id = seed_deployment()

    mock_container = MagicMock()
    mock_container.labels = {
        "autohealcloud.managed": "true",
        "autohealcloud.deployment_id": dep_id,
    }
    mock_container.status = "running"
    mock_client = MagicMock()
    mock_client.containers.get.return_value = mock_container

    db = SessionLocal()
    try:
        # 1. Container restarts, but health check stays CRITICAL -> FAILED
        with (
            patch("app.services.self_healing_service.docker.from_env", return_value=mock_client),
            patch(
                "app.services.monitoring_service.collect_deployment_snapshot",
                return_value=_http_down_snap(),
            ),
        ):
            failed_event = execute_recovery(
                db,
                deployment_id=dep_id,
                action=RecoveryAction.RESTART_CONTAINER.value,
                trigger_mode=RecoveryTriggerMode.MANUAL.value,
                failure_reason="App still failing health probe",
                settings=test_settings,
            )
        assert failed_event.status == RecoveryEventStatus.FAILED.value
        assert "Health verification failed" in failed_event.error_message

        # Reset cooldown so next attempt executes immediately for Docker-down test
        policy = get_or_create_policy(db, deployment_id=dep_id, settings=test_settings)
        policy.last_recovery_at = datetime.now(timezone.utc) - timedelta(seconds=120)
        db.commit()

        # 2. Docker daemon error during restart -> FAILED cleanly without crash
        with patch("app.services.self_healing_service.docker.from_env", side_effect=DockerException("daemon down")):
            docker_err_event = execute_recovery(
                db,
                deployment_id=dep_id,
                action=RecoveryAction.RESTART_CONTAINER.value,
                trigger_mode=RecoveryTriggerMode.MANUAL.value,
                failure_reason="Docker unreachable",
                settings=test_settings,
            )
        assert docker_err_event.status == RecoveryEventStatus.FAILED.value
        assert "Docker daemon error" in docker_err_event.error_message
    finally:
        db.close()


def test_policy_retry_limit_cooldown_disabled_and_manual_auth(healing_test_env) -> None:
    app, SessionLocal, test_settings, seed_deployment = healing_test_env
    _, _, dep_id = seed_deployment()
    other_app_id = str(uuid.uuid4())
    headers = {"X-Monitoring-Token": TEST_MONITORING_TOKEN}

    # 1. Auth & ownership checks
    assert asyncio.run(_request(app, "GET", "/api/self-healing/policies")).status_code == 401
    assert asyncio.run(_request(app, "POST", f"/api/self-healing/deployments/{dep_id}/recover")).status_code == 401
    assert (
        asyncio.run(
            _request(
                app,
                "POST",
                f"/api/self-healing/deployments/{dep_id}/recover?application_id={other_app_id}",
                headers=headers,
            )
        ).status_code
        == 403
    )

    # 2. Missing deployment -> 404
    missing_id = str(uuid.uuid4())
    assert (
        asyncio.run(
            _request(app, "POST", f"/api/self-healing/deployments/{missing_id}/recover", headers=headers)
        ).status_code
        == 404
    )

    # 3. Disabled policy blocks automatic recovery
    db = SessionLocal()
    try:
        dep = db.get(Deployment, dep_id)
        record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=_stopped_snap())
    finally:
        db.close()

    disable_resp = asyncio.run(
        _request(
            app,
            "PUT",
            f"/api/self-healing/policies/{dep_id}",
            headers=headers,
            json={"enabled": False},
        )
    )
    assert disable_resp.status_code == 200
    assert disable_resp.json()["enabled"] is False

    db = SessionLocal()
    try:
        blocked_auto = evaluate_and_trigger_auto_recovery(db, deployment_id=dep_id, settings=test_settings)
        assert blocked_auto is not None
        assert blocked_auto.status == RecoveryEventStatus.BLOCKED.value
        assert "disabled" in blocked_auto.error_message.lower()
    finally:
        db.close()

    # Manual recovery also blocked when policy disabled
    manual_blocked = asyncio.run(
        _request(
            app,
            "POST",
            f"/api/self-healing/deployments/{dep_id}/recover",
            headers=headers,
            json={"action": "RESTART_CONTAINER", "reason": "Try while disabled"},
        )
    )
    assert manual_blocked.status_code == 409

    # 4. Re-enable with max_retries=1, cooldown=60 -> 1st manual VERIFY_HEALTH runs, 2nd blocked by cooldown, after cooldown blocked by retry limit
    upd = asyncio.run(
        _request(
            app,
            "PUT",
            f"/api/self-healing/policies/{dep_id}",
            headers=headers,
            json={"enabled": True, "auto_recovery_enabled": False, "max_retries": 1, "cooldown_seconds": 60},
        )
    )
    assert upd.status_code == 200

    # Auto mode is disabled -> auto recovery blocked even though enabled=True
    db = SessionLocal()
    try:
        blocked_mode = evaluate_and_trigger_auto_recovery(db, deployment_id=dep_id, settings=test_settings)
        assert blocked_mode is not None
        assert blocked_mode.status == RecoveryEventStatus.BLOCKED.value
        assert "automatic recovery is disabled" in blocked_mode.error_message.lower()
    finally:
        db.close()

    # Manual VERIFY_HEALTH succeeds (using mocked healthy snapshot) -> consumes retry 1/1 and starts cooldown
    with patch(
        "app.services.monitoring_service.collect_deployment_snapshot",
        return_value=_healthy_snap(),
    ):
        manual_ok = asyncio.run(
            _request(
                app,
                "POST",
                f"/api/self-healing/deployments/{dep_id}/recover",
                headers=headers,
                json={"action": "VERIFY_HEALTH", "reason": "Manual verify"},
            )
        )
    assert manual_ok.status_code == 201
    assert manual_ok.json()["status"] == "RECOVERED"

    # Second manual attempt blocked by retry limit (1/1)
    retry_blocked = asyncio.run(
        _request(
            app,
            "POST",
            f"/api/self-healing/deployments/{dep_id}/recover",
            headers=headers,
            json={"action": "VERIFY_HEALTH", "reason": "Exceeds retry limit"},
        )
    )
    assert retry_blocked.status_code == 409
    assert "retry limit" in retry_blocked.json()["error"]["message"].lower()

    # Increase max_retries=5 without resetting cooldown -> blocked by active cooldown
    asyncio.run(
        _request(
            app,
            "PUT",
            f"/api/self-healing/policies/{dep_id}",
            headers=headers,
            json={"max_retries": 5},
        )
    )
    cooldown_blocked = asyncio.run(
        _request(
            app,
            "POST",
            f"/api/self-healing/deployments/{dep_id}/recover",
            headers=headers,
            json={"action": "VERIFY_HEALTH", "reason": "During cooldown"},
        )
    )
    assert cooldown_blocked.status_code == 409
    assert "cooldown" in cooldown_blocked.json()["error"]["message"].lower()


def test_duplicate_concurrent_recovery_prevented(healing_test_env) -> None:
    app, SessionLocal, test_settings, seed_deployment = healing_test_env
    _, _, dep_id = seed_deployment()
    headers = {"X-Monitoring-Token": TEST_MONITORING_TOKEN}

    # Seed an active RUNNING recovery event in DB
    db = SessionLocal()
    try:
        db.add(
            RecoveryEvent(
                deployment_id=dep_id,
                recovery_action=RecoveryAction.RESTART_CONTAINER.value,
                status=RecoveryEventStatus.RUNNING.value,
                trigger_mode=RecoveryTriggerMode.AUTO.value,
                failure_reason="In flight",
                attempt_number=1,
            )
        )
        db.commit()

        with pytest.raises(RecoveryConcurrencyError):
            execute_recovery(
                db,
                deployment_id=dep_id,
                action=RecoveryAction.RESTART_CONTAINER.value,
                trigger_mode=RecoveryTriggerMode.MANUAL.value,
                failure_reason="Concurrent test",
                settings=test_settings,
            )
    finally:
        db.close()

    resp = asyncio.run(
        _request(
            app,
            "POST",
            f"/api/self-healing/deployments/{dep_id}/recover",
            headers=headers,
            json={"action": "RESTART_CONTAINER", "reason": "Concurrent API test"},
        )
    )
    assert resp.status_code == 409


@pytest.mark.skipif(
    not _docker_daemon_available(),
    reason="Docker daemon is not running on this host; live self-healing test requires Docker Desktop.",
)
def test_live_docker_self_healing_restart_and_verification(healing_test_env) -> None:
    """Real end-to-end Docker deployment crash -> confirmed detection -> managed restart -> HTTP verification -> cleanup."""
    app, SessionLocal, test_settings, seed_deployment = healing_test_env
    server_js = (
        "const http = require('http');\n"
        "const port = Number(process.env.PORT || 8080);\n"
        "const server = http.createServer((req, res) => {\n"
        "  res.writeHead(200, { 'Content-Type': 'application/json' });\n"
        "  res.end(JSON.stringify({ healthy: true }));\n"
        "});\n"
        "server.listen(port, '0.0.0.0');\n"
    )
    app_id, build_id, seed_dep_id = seed_deployment(
        app_name="live-self-heal-node",
        deployment_status=DeploymentStatus.STOPPED.value,
        container_id=None,
        files={
            "package.json": json.dumps(
                {
                    "name": "live-self-heal-node",
                    "version": "1.0.0",
                    "scripts": {"start": "node server.js"},
                    "dependencies": {},
                }
            ),
            "package-lock.json": json.dumps(
                {
                    "name": "live-self-heal-node",
                    "version": "1.0.0",
                    "lockfileVersion": 3,
                    "packages": {"": {"name": "live-self-heal-node", "version": "1.0.0"}},
                }
            ),
            "server.js": server_js,
        },
    )

    headers = {"X-Monitoring-Token": TEST_MONITORING_TOKEN}
    dep_id = None
    expected_image_tag = f"autohealcloud/app-{app_id.replace('-', '')[:12]}:{build_id.replace('-', '')[:12]}"

    try:
        deploy_resp = asyncio.run(
            _request(app, "POST", f"/api/applications/{app_id}/deploy", json={"build_id": build_id})
        )
        assert deploy_resp.status_code == 201, deploy_resp.text
        dep_data = deploy_resp.json()
        dep_id = dep_data["deployment_id"]
        container_id = dep_data["container_id"]

        # Simulate unexpected container stop directly on Docker while deployment record expects RUNNING
        client = docker.from_env()
        try:
            client.containers.get(container_id).stop(timeout=5)
        finally:
            client.close()

        # Monitoring sample detects stopped container & creates CONTAINER_STOPPED alert
        health_resp = asyncio.run(
            _request(app, "GET", f"/api/deployments/{dep_id}/health", headers=headers)
        )
        assert health_resp.status_code == 200
        assert health_resp.json()["health_classification"] == "CRITICAL"

        # Auto-healing restarts the managed container and verifies HTTP 200 recovery
        db = SessionLocal()
        try:
            event = evaluate_and_trigger_auto_recovery(db, deployment_id=dep_id, settings=test_settings)
            assert event is not None
            assert event.status == RecoveryEventStatus.RECOVERED.value
            assert event.verification_result == "HEALTHY"
            assert event.alert_id is not None
        finally:
            db.close()

        # Verify container is accessible again through Stage 3 proxy
        proxy_resp = asyncio.run(_request(app, "GET", f"/apps/{dep_id}/"))
        assert proxy_resp.status_code == 200
        assert proxy_resp.json()["healthy"] is True

        # Clean up deployment
        del_resp = asyncio.run(_request(app, "DELETE", f"/api/deployments/{dep_id}"))
        assert del_resp.status_code == 200
        dep_id = None
    finally:
        client = docker.from_env()
        try:
            for target_id in (dep_id, seed_dep_id):
                if target_id:
                    for c in client.containers.list(
                        all=True,
                        filters={"label": f"autohealcloud.deployment_id={target_id}"},
                    ):
                        c.remove(force=True)
            try:
                client.images.remove(expected_image_tag, force=True)
            except ImageNotFound:
                pass
        finally:
            client.close()
