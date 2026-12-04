import asyncio
import json
import subprocess
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Generator
from unittest.mock import patch

import docker
import httpx
import pytest
from docker.errors import DockerException, ImageNotFound
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from starlette.websockets import WebSocketDisconnect

import app.models  # noqa: F401
from app.core.config import Settings, get_settings
from app.core.database import Base, get_db, reset_db_state
from app.core.monitoring_security import rate_limiter
from app.main import create_app
from app.models.application import Application
from app.models.build import Build, BuildStatus
from app.models.deployment import Deployment, DeploymentStatus
from app.models.monitoring import Alert, HealthClassification, MonitoringMetric
from app.services.monitoring_hub import monitoring_hub
from app.services.monitoring_service import (
    ContainerTelemetrySnapshot,
    HttpHealthProbe,
    calculate_cpu_percent,
    calculate_memory_stats,
    calculate_uptime_seconds,
    extract_network_io,
    record_monitoring_sample,
)

TEST_MONITORING_TOKEN = "stage4-secret-monitoring-token"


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
def monitoring_test_env(tmp_path: Path):
    """Isolated FastAPI app, DB, and settings with Stage 4 monitoring authentication enabled."""
    rate_limiter.reset()
    db_file = tmp_path / "test_stage4.db"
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
        deploy_port_min=18600,
        deploy_port_max=18699,
        database_url=f"sqlite:///{db_file}",
        monitoring_api_token=TEST_MONITORING_TOKEN,
        monitoring_interval_seconds=2,
        monitoring_retention_hours=1,
        monitoring_max_records_per_deployment=20,
        monitoring_rate_limit_per_minute=200,
        monitoring_cpu_warning_percent=70.0,
        monitoring_cpu_critical_percent=90.0,
        monitoring_memory_warning_percent=75.0,
        monitoring_memory_critical_percent=90.0,
        monitoring_sustained_breach_count=2,
        monitoring_health_failure_confirmation_count=2,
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
        app_name: str = "monitored-app",
        deployment_status: str = DeploymentStatus.RUNNING.value,
        assigned_port: int = 18601,
        container_id: str | None = "dummy-container-id",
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
                    assigned_port=assigned_port,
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
        asyncio.run(monitoring_hub.shutdown())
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


def test_metric_calculation_helpers() -> None:
    # 1. CPU calculation (2 CPUs, delta 500M out of 2B system -> 50%)
    stats = {
        "cpu_stats": {
            "cpu_usage": {"total_usage": 1_500_000_000, "percpu_usage": [750, 750]},
            "system_cpu_usage": 12_000_000_000,
            "online_cpus": 2,
        },
        "precpu_stats": {
            "cpu_usage": {"total_usage": 1_000_000_000},
            "system_cpu_usage": 10_000_000_000,
        },
        "memory_stats": {
            "usage": 150 * 1024 * 1024,
            "limit": 256 * 1024 * 1024,
            "stats": {"inactive_file": 22 * 1024 * 1024},
        },
        "networks": {
            "eth0": {"rx_bytes": 1200, "tx_bytes": 3400},
            "eth1": {"rx_bytes": 800, "tx_bytes": 600},
        },
    }
    assert calculate_cpu_percent(stats) == 50.0

    # 2. Memory calculation (150 - 22 = 128 MiB of 256 MiB = 50.0%)
    usage, limit, mem_pct = calculate_memory_stats(stats)
    assert usage == 128 * 1024 * 1024
    assert limit == 256 * 1024 * 1024
    assert mem_pct == 50.0

    # 3. Network I/O
    rx, tx = extract_network_io(stats)
    assert rx == 2000
    assert tx == 4000

    # 4. Container uptime (11:59:00.123456Z -> 12:00:30.000000Z = 89.87s -> 89s)
    now = datetime(2026, 12, 4, 12, 0, 30, tzinfo=timezone.utc)
    uptime = calculate_uptime_seconds(
        {"Running": True, "StartedAt": "2026-12-04T11:59:00.123456789Z"},
        now=now,
    )
    assert uptime == 89
    assert calculate_uptime_seconds({"Running": False, "StartedAt": "2026-12-04T11:59:00Z"}, now=now) == 0


def test_health_classification_alerts_dedup_restart_and_retention(monitoring_test_env) -> None:
    app, SessionLocal, test_settings, seed_deployment = monitoring_test_env
    app_id, _, dep_id = seed_deployment()
    headers = {"X-Monitoring-Token": TEST_MONITORING_TOKEN}

    db = SessionLocal()
    try:
        dep = db.get(Deployment, dep_id)

        # Sample 1: Healthy
        healthy_snap = ContainerTelemetrySnapshot(
            docker_available=True,
            container_status="running",
            cpu_percent=12.5,
            memory_usage_bytes=64 * 1024 * 1024,
            memory_limit_bytes=256 * 1024 * 1024,
            memory_percent=25.0,
            network_rx_bytes=1024,
            network_tx_bytes=2048,
            uptime_seconds=60,
            restart_count=0,
            exit_code=0,
            docker_health_status="none",
            http_probe=HttpHealthProbe(ok=True, status_code=200, response_ms=8.5, error_code=None),
        )
        m1, hc1, alerts1 = record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=healthy_snap)
        assert m1.health_classification == HealthClassification.HEALTHY.value
        assert hc1.health_check_result == "PASS"
        assert alerts1 == []

        # Sample 2 & 3: Sustained high CPU -> WARNING on 1st spike, CRITICAL on 2nd consecutive spike; only 1 deduplicated HIGH_CPU alert
        high_cpu_snap = ContainerTelemetrySnapshot(
            docker_available=True,
            container_status="running",
            cpu_percent=95.0,
            memory_usage_bytes=64 * 1024 * 1024,
            memory_limit_bytes=256 * 1024 * 1024,
            memory_percent=25.0,
            network_rx_bytes=2048,
            network_tx_bytes=4096,
            uptime_seconds=70,
            restart_count=1,  # Restart count increased!
            exit_code=0,
            docker_health_status="none",
            http_probe=HttpHealthProbe(ok=True, status_code=200, response_ms=10.0, error_code=None),
        )
        m2, _, alerts2 = record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=high_cpu_snap)
        assert m2.health_classification == HealthClassification.WARNING.value
        assert m2.restart_count == 1
        assert {a.alert_type for a in alerts2} == {"HIGH_CPU", "CONTAINER_RESTART"}

        m3, _, alerts3 = record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=high_cpu_snap)
        assert m3.health_classification == HealthClassification.CRITICAL.value
        high_cpu_alerts = [a for a in alerts3 if a.alert_type == "HIGH_CPU"]
        assert len(high_cpu_alerts) == 1
        assert high_cpu_alerts[0].severity == "CRITICAL"

        # Sample 4 & 5: Failed HTTP health checks -> 1st WARNING, 2nd CRITICAL + APP_UNAVAILABLE alert
        down_http_snap = ContainerTelemetrySnapshot(
            docker_available=True,
            container_status="running",
            cpu_percent=10.0,
            memory_usage_bytes=64 * 1024 * 1024,
            memory_limit_bytes=256 * 1024 * 1024,
            memory_percent=25.0,
            network_rx_bytes=2048,
            network_tx_bytes=4096,
            uptime_seconds=80,
            restart_count=1,
            exit_code=0,
            docker_health_status="none",
            http_probe=HttpHealthProbe(ok=False, status_code=None, response_ms=None, error_code="CONNECTION_REFUSED"),
        )
        m4, hc4, _ = record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=down_http_snap)
        assert m4.health_classification == HealthClassification.WARNING.value
        assert hc4.consecutive_failures == 1

        m5, hc5, alerts5 = record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=down_http_snap)
        assert m5.health_classification == HealthClassification.CRITICAL.value
        assert hc5.consecutive_failures == 2
        assert any(a.alert_type == "APP_UNAVAILABLE" and a.severity == "CRITICAL" for a in alerts5)
        resolved_cpu = db.scalar(
            select(Alert).where(Alert.deployment_id == dep_id, Alert.alert_type == "HIGH_CPU")
        )
        assert resolved_cpu is not None
        assert resolved_cpu.resolved is True
        assert resolved_cpu.resolved_at is not None

        # Sample 6: Stopped container -> CRITICAL + CONTAINER_STOPPED alert; plus verify max_records_per_deployment=5 retention!
        stopped_snap = ContainerTelemetrySnapshot(
            docker_available=True,
            container_status="exited",
            cpu_percent=0.0,
            memory_usage_bytes=0,
            memory_limit_bytes=0,
            memory_percent=0.0,
            network_rx_bytes=0,
            network_tx_bytes=0,
            uptime_seconds=0,
            restart_count=1,
            exit_code=137,
            docker_health_status="none",
            http_probe=HttpHealthProbe(ok=False, status_code=None, response_ms=None, error_code="CONTAINER_STOPPED"),
        )
        m6, _, alerts6 = record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=stopped_snap)
        assert m6.health_classification == HealthClassification.CRITICAL.value
        assert m6.exit_code == 137
        assert any(a.alert_type == "CONTAINER_STOPPED" for a in alerts6)

        # Retention cap = 20 records: seed extra samples to exceed cap and confirm pruning
        for _ in range(18):
            record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=healthy_snap)

        stored_count = len(
            db.scalars(select(MonitoringMetric).where(MonitoringMetric.deployment_id == dep_id)).all()
        )
        assert stored_count == 20

        # Time-based retention: insert an old metric (> 1h) and verify pruning removes it
        old_metric = MonitoringMetric(
            application_id=app_id,
            deployment_id=dep_id,
            container_status="running",
            health_classification="HEALTHY",
            health_check_result="PASS",
            recorded_at=datetime.now(timezone.utc) - timedelta(hours=3),
        )
        db.add(old_metric)
        db.commit()
        old_metric_id = old_metric.metric_id
        db.expunge(old_metric)
        record_monitoring_sample(db, deployment=dep, settings=test_settings, snapshot=healthy_snap)
        assert db.get(MonitoringMetric, old_metric_id) is None
    finally:
        db.close()

    # Verify REST retrieval, alert acknowledgment, and docker-unavailable UNKNOWN behavior
    metrics_resp = asyncio.run(_request(app, "GET", f"/api/deployments/{dep_id}/metrics?limit=50", headers=headers))
    assert metrics_resp.status_code == 200
    assert metrics_resp.json()["total"] == 20

    alerts_resp = asyncio.run(_request(app, "GET", f"/api/monitoring/alerts?deployment_id={dep_id}", headers=headers))
    assert alerts_resp.status_code == 200
    assert alerts_resp.json()["total"] >= 1
    first_alert_id = alerts_resp.json()["items"][0]["alert_id"]

    ack_resp = asyncio.run(_request(app, "POST", f"/api/monitoring/alerts/{first_alert_id}/acknowledge", headers=headers))
    assert ack_resp.status_code == 200
    assert ack_resp.json()["acknowledged"] is True

    # Docker daemon unavailable -> UNKNOWN
    with patch("app.services.monitoring_service.docker.from_env", side_effect=DockerException("daemon down")):
        health_resp = asyncio.run(_request(app, "GET", f"/api/deployments/{dep_id}/health", headers=headers))
    assert health_resp.status_code == 200
    assert health_resp.json()["health_classification"] == "UNKNOWN"
    assert health_resp.json()["health_check_result"] == "DOCKER_UNAVAILABLE"


def test_monitoring_auth_authorization_and_websocket_cleanup(monitoring_test_env) -> None:
    app, _, _, seed_deployment = monitoring_test_env
    app_id, _, dep_id = seed_deployment()
    other_app_id = str(uuid.uuid4())
    headers = {"X-Monitoring-Token": TEST_MONITORING_TOKEN}

    # 1. Unauthenticated REST rejected (401)
    assert asyncio.run(_request(app, "GET", "/api/monitoring/overview")).status_code == 401
    assert asyncio.run(_request(app, "GET", f"/api/deployments/{dep_id}/metrics")).status_code == 401
    assert asyncio.run(_request(app, "GET", f"/api/deployments/{dep_id}/health")).status_code == 401
    assert asyncio.run(_request(app, "GET", "/api/monitoring/alerts")).status_code == 401

    # 2. Cross-application access rejected (403)
    forbidden_resp = asyncio.run(
        _request(
            app,
            "GET",
            f"/api/deployments/{dep_id}/metrics?application_id={other_app_id}",
            headers=headers,
        )
    )
    assert forbidden_resp.status_code == 403

    # 3. WebSocket unauthenticated / wrong token / wrong ownership rejected; valid multi-client stream & cleanup
    with patch("app.services.monitoring_service.docker.from_env", side_effect=DockerException("no docker")):
        with TestClient(app) as client:
            # Missing token -> closed 4001
            with pytest.raises(WebSocketDisconnect) as exc_info:
                with client.websocket_connect(f"/api/monitoring/ws/{dep_id}"):
                    pass
            assert exc_info.value.code == 4001

            # Wrong application ownership -> closed 4003
            with pytest.raises(WebSocketDisconnect) as exc_ownership:
                with client.websocket_connect(
                    f"/api/monitoring/ws/{dep_id}?token={TEST_MONITORING_TOKEN}&application_id={other_app_id}"
                ):
                    pass
            assert exc_ownership.value.code == 4003

            # Valid connections: 2 clients share 1 collector task, then clean up completely on disconnect
            ws_url = f"/api/monitoring/ws/{dep_id}?token={TEST_MONITORING_TOKEN}&application_id={app_id}"
            with client.websocket_connect(ws_url) as ws1:
                msg1 = ws1.receive_json()
                assert msg1["type"] == "telemetry"
                assert msg1["deployment_id"] == dep_id
                assert monitoring_hub.subscriber_count(dep_id) == 1
                assert monitoring_hub.active_task_count() == 1

                with client.websocket_connect(ws_url) as ws2:
                    assert monitoring_hub.subscriber_count(dep_id) == 2
                    assert monitoring_hub.active_task_count() == 1
                    ws2.send_text("ping")
                    pong = ws2.receive_json()
                    assert pong in ({"type": "pong"}, msg1) or pong["type"] in ("pong", "telemetry")

                deadline = time.monotonic() + 2.0
                while monitoring_hub.subscriber_count(dep_id) != 1 and time.monotonic() < deadline:
                    time.sleep(0.05)
                assert monitoring_hub.subscriber_count(dep_id) == 1

            # After both disconnect, subscriber count & collector tasks return to 0
            deadline = time.monotonic() + 2.0
            while (
                monitoring_hub.subscriber_count(dep_id) != 0
                or monitoring_hub.active_task_count() != 0
            ) and time.monotonic() < deadline:
                time.sleep(0.05)
            assert monitoring_hub.subscriber_count(dep_id) == 0
            assert monitoring_hub.active_task_count() == 0


@pytest.mark.skipif(
    not _docker_daemon_available(),
    reason="Docker daemon is not running on this host; live monitoring test requires Docker Desktop.",
)
def test_live_docker_monitoring_metrics_alerts_and_websocket(monitoring_test_env) -> None:
    """Real end-to-end Docker deployment + live container stats + HTTP probe + WebSocket + stop alert + cleanup."""
    app, _, _, seed_deployment = monitoring_test_env
    server_js = (
        "const http = require('http');\n"
        "const port = Number(process.env.PORT || 8080);\n"
        "const server = http.createServer((req, res) => {\n"
        "  res.writeHead(200, { 'Content-Type': 'application/json' });\n"
        "  res.end(JSON.stringify({ status: 'ok' }));\n"
        "});\n"
        "server.listen(port, '0.0.0.0');\n"
    )
    app_id, build_id, seed_dep_id = seed_deployment(
        app_name="live-monitored-node",
        deployment_status=DeploymentStatus.STOPPED.value,
        container_id=None,
        files={
            "package.json": json.dumps(
                {
                    "name": "live-monitored-node",
                    "version": "1.0.0",
                    "scripts": {"start": "node server.js"},
                    "dependencies": {},
                }
            ),
            "package-lock.json": json.dumps(
                {
                    "name": "live-monitored-node",
                    "version": "1.0.0",
                    "lockfileVersion": 3,
                    "packages": {"": {"name": "live-monitored-node", "version": "1.0.0"}},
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
        dep_id = deploy_resp.json()["deployment_id"]

        # 1. Live health check via REST collects actual Docker stats & HTTP 200
        health_resp = asyncio.run(
            _request(app, "GET", f"/api/deployments/{dep_id}/health", headers=headers)
        )
        assert health_resp.status_code == 200
        hc = health_resp.json()
        assert hc["container_status"] == "running"
        assert hc["http_status_code"] == 200
        assert hc["health_classification"] == "HEALTHY"

        # 2. Live WebSocket receives real container telemetry
        with TestClient(app) as client:
            with client.websocket_connect(
                f"/api/monitoring/ws/{dep_id}?token={TEST_MONITORING_TOKEN}&application_id={app_id}"
            ) as ws:
                payload = ws.receive_json()
                assert payload["type"] == "telemetry"
                assert payload["metric"]["container_status"] == "running"
                assert payload["metric"]["memory_limit_bytes"] > 0
                assert payload["health"]["http_status_code"] == 200

        # 3. Overview endpoint reports healthy container
        ov_resp = asyncio.run(_request(app, "GET", "/api/monitoring/overview", headers=headers))
        assert ov_resp.status_code == 200
        assert ov_resp.json()["healthy_containers"] >= 1

        # 4. Stop container -> live monitoring detects stopped container & generates CONTAINER_STOPPED alert
        stop_resp = asyncio.run(_request(app, "POST", f"/api/deployments/{dep_id}/stop"))
        assert stop_resp.status_code == 200

        stopped_health = asyncio.run(
            _request(app, "GET", f"/api/deployments/{dep_id}/health", headers=headers)
        )
        assert stopped_health.status_code == 200
        assert stopped_health.json()["health_classification"] == "CRITICAL"

        alerts_resp = asyncio.run(
            _request(app, "GET", f"/api/monitoring/alerts?deployment_id={dep_id}&resolved=false", headers=headers)
        )
        assert alerts_resp.status_code == 200
        assert any(a["alert_type"] == "CONTAINER_STOPPED" for a in alerts_resp.json()["items"])

        # 5. Cleanup deployment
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
