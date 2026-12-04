import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import docker
import httpx
from docker.errors import DockerException, NotFound
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models.deployment import Deployment
from app.models.monitoring import Alert, HealthCheck, MonitoringMetric
from app.services.alert_service import evaluate_and_sync_alerts
from app.services.health_service import evaluate_health

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class HttpHealthProbe:
    ok: Optional[bool]
    status_code: Optional[int]
    response_ms: Optional[float]
    error_code: Optional[str]


@dataclass(frozen=True)
class ContainerTelemetrySnapshot:
    docker_available: bool
    container_status: str
    cpu_percent: float
    memory_usage_bytes: int
    memory_limit_bytes: int
    memory_percent: float
    network_rx_bytes: int
    network_tx_bytes: int
    uptime_seconds: int
    restart_count: int
    exit_code: Optional[int]
    docker_health_status: Optional[str]
    http_probe: HttpHealthProbe


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def calculate_cpu_percent(stats: dict[str, Any]) -> float:
    """Compute container CPU percentage using Docker CPU delta formula."""
    cpu_stats = stats.get("cpu_stats") or {}
    precpu_stats = stats.get("precpu_stats") or {}
    cpu_usage = cpu_stats.get("cpu_usage") or {}
    precpu_usage = precpu_stats.get("cpu_usage") or {}

    cpu_delta = float(cpu_usage.get("total_usage") or 0) - float(
        precpu_usage.get("total_usage") or 0
    )
    system_delta = float(cpu_stats.get("system_cpu_usage") or 0) - float(
        precpu_stats.get("system_cpu_usage") or 0
    )

    online_cpus = cpu_stats.get("online_cpus")
    if not online_cpus:
        percpu = cpu_usage.get("percpu_usage") or []
        online_cpus = len(percpu) if percpu else 1

    if system_delta > 0.0 and cpu_delta > 0.0:
        return round((cpu_delta / system_delta) * float(online_cpus) * 100.0, 2)
    return 0.0


def calculate_memory_stats(stats: dict[str, Any]) -> tuple[int, int, float]:
    """Compute active memory usage bytes, limit bytes, and memory percentage."""
    mem_stats = stats.get("memory_stats") or {}
    raw_usage = int(mem_stats.get("usage") or 0)
    details = mem_stats.get("stats") or {}
    cache = int(details.get("inactive_file") or details.get("cache") or 0)
    usage = max(0, raw_usage - cache)
    limit = int(mem_stats.get("limit") or 0)
    percent = round((usage / limit) * 100.0, 2) if limit > 0 else 0.0
    return usage, limit, percent


def extract_network_io(stats: dict[str, Any]) -> tuple[int, int]:
    """Sum received and transmitted bytes across all container network interfaces."""
    networks = stats.get("networks") or {}
    rx_total = 0
    tx_total = 0
    for iface in networks.values():
        if isinstance(iface, dict):
            rx_total += int(iface.get("rx_bytes") or 0)
            tx_total += int(iface.get("tx_bytes") or 0)
    return rx_total, tx_total


def calculate_uptime_seconds(state: dict[str, Any], now: Optional[datetime] = None) -> int:
    """Calculate container uptime in seconds from Docker State.StartedAt."""
    if not state.get("Running"):
        return 0
    started_raw = state.get("StartedAt")
    if not started_raw or not isinstance(started_raw, str):
        return 0

    cleaned = started_raw.strip()
    if cleaned.startswith("0001-01-01"):
        return 0

    # Normalize Z suffix and truncate sub-microsecond nanoseconds if present
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    if "." in cleaned:
        head, tail = cleaned.split(".", 1)
        tz_idx = max(tail.find("+"), tail.find("-"))
        if tz_idx != -1:
            frac = tail[:tz_idx][:6]
            tz = tail[tz_idx:]
            cleaned = f"{head}.{frac}{tz}"
        else:
            cleaned = f"{head}.{tail[:6]}"

    try:
        started_at = datetime.fromisoformat(cleaned)
    except ValueError:
        return 0

    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)

    ref_now = now or _utc_now()
    return max(0, int((ref_now - started_at).total_seconds()))


def probe_application_http(port: Optional[int], settings: Settings) -> HttpHealthProbe:
    """Perform a bounded HTTP health probe against localhost-bound application port."""
    if (
        port is None
        or port < settings.deploy_port_min
        or port > settings.deploy_port_max
    ):
        return HttpHealthProbe(
            ok=False,
            status_code=None,
            response_ms=None,
            error_code="INVALID_PORT",
        )

    url = f"http://127.0.0.1:{port}/"
    start = time.perf_counter()
    try:
        with httpx.Client(timeout=3.0, follow_redirects=False) as client:
            resp = client.get(url)
        elapsed_ms = round((time.perf_counter() - start) * 1000.0, 2)
        if resp.status_code < 500:
            return HttpHealthProbe(
                ok=True,
                status_code=resp.status_code,
                response_ms=elapsed_ms,
                error_code=None,
            )
        return HttpHealthProbe(
            ok=False,
            status_code=resp.status_code,
            response_ms=elapsed_ms,
            error_code=f"HTTP_ERROR_{resp.status_code}",
        )
    except httpx.TimeoutException:
        return HttpHealthProbe(
            ok=False,
            status_code=None,
            response_ms=None,
            error_code="TIMEOUT",
        )
    except httpx.ConnectError:
        return HttpHealthProbe(
            ok=False,
            status_code=None,
            response_ms=None,
            error_code="CONNECTION_REFUSED",
        )
    except httpx.RequestError:
        return HttpHealthProbe(
            ok=False,
            status_code=None,
            response_ms=None,
            error_code="UNREACHABLE",
        )


def collect_deployment_snapshot(
    deployment: Deployment,
    settings: Settings,
) -> ContainerTelemetrySnapshot:
    """Collect a single non-streaming telemetry snapshot from Docker and HTTP probe."""
    if not deployment.container_id:
        return ContainerTelemetrySnapshot(
            docker_available=True,
            container_status="missing",
            cpu_percent=0.0,
            memory_usage_bytes=0,
            memory_limit_bytes=0,
            memory_percent=0.0,
            network_rx_bytes=0,
            network_tx_bytes=0,
            uptime_seconds=0,
            restart_count=0,
            exit_code=None,
            docker_health_status=None,
            http_probe=HttpHealthProbe(ok=False, status_code=None, response_ms=None, error_code="NO_CONTAINER"),
        )

    client: Optional[docker.DockerClient] = None
    try:
        client = docker.from_env()
        client.ping()
    except DockerException:
        if client is not None:
            client.close()
        return ContainerTelemetrySnapshot(
            docker_available=False,
            container_status="unknown",
            cpu_percent=0.0,
            memory_usage_bytes=0,
            memory_limit_bytes=0,
            memory_percent=0.0,
            network_rx_bytes=0,
            network_tx_bytes=0,
            uptime_seconds=0,
            restart_count=0,
            exit_code=None,
            docker_health_status=None,
            http_probe=HttpHealthProbe(ok=None, status_code=None, response_ms=None, error_code="DOCKER_UNAVAILABLE"),
        )

    try:
        container = client.containers.get(deployment.container_id)
        container.reload()
        attrs = container.attrs or {}
        state = attrs.get("State") or {}
        container_status = str(state.get("Status") or container.status or "unknown").lower()
        restart_count = int(attrs.get("RestartCount") or 0)
        exit_code = state.get("ExitCode")
        uptime_seconds = calculate_uptime_seconds(state)
        health_obj = state.get("Health")
        docker_health_status = (
            str(health_obj.get("Status")).lower()
            if isinstance(health_obj, dict) and health_obj.get("Status")
            else "none"
        )

        if container_status == "running":
            stats = container.stats(stream=False)
            cpu_percent = calculate_cpu_percent(stats)
            mem_usage, mem_limit, mem_percent = calculate_memory_stats(stats)
            rx_bytes, tx_bytes = extract_network_io(stats)
            http_probe = probe_application_http(deployment.assigned_port, settings)
        else:
            cpu_percent = 0.0
            mem_usage, mem_limit, mem_percent = 0, 0, 0.0
            rx_bytes, tx_bytes = 0, 0
            http_probe = HttpHealthProbe(
                ok=False,
                status_code=None,
                response_ms=None,
                error_code="CONTAINER_STOPPED",
            )

        return ContainerTelemetrySnapshot(
            docker_available=True,
            container_status=container_status,
            cpu_percent=cpu_percent,
            memory_usage_bytes=mem_usage,
            memory_limit_bytes=mem_limit,
            memory_percent=mem_percent,
            network_rx_bytes=rx_bytes,
            network_tx_bytes=tx_bytes,
            uptime_seconds=uptime_seconds,
            restart_count=restart_count,
            exit_code=exit_code,
            docker_health_status=docker_health_status,
            http_probe=http_probe,
        )
    except NotFound:
        return ContainerTelemetrySnapshot(
            docker_available=True,
            container_status="missing",
            cpu_percent=0.0,
            memory_usage_bytes=0,
            memory_limit_bytes=0,
            memory_percent=0.0,
            network_rx_bytes=0,
            network_tx_bytes=0,
            uptime_seconds=0,
            restart_count=0,
            exit_code=None,
            docker_health_status=None,
            http_probe=HttpHealthProbe(ok=False, status_code=None, response_ms=None, error_code="CONTAINER_MISSING"),
        )
    except DockerException:
        return ContainerTelemetrySnapshot(
            docker_available=False,
            container_status="unknown",
            cpu_percent=0.0,
            memory_usage_bytes=0,
            memory_limit_bytes=0,
            memory_percent=0.0,
            network_rx_bytes=0,
            network_tx_bytes=0,
            uptime_seconds=0,
            restart_count=0,
            exit_code=None,
            docker_health_status=None,
            http_probe=HttpHealthProbe(ok=None, status_code=None, response_ms=None, error_code="DOCKER_UNAVAILABLE"),
        )
    finally:
        client.close()


def prune_old_monitoring_records(
    db: Session,
    *,
    settings: Settings,
    deployment_id: str,
) -> None:
    """Enforce time-based retention and per-deployment record caps."""
    cutoff = _utc_now() - timedelta(hours=settings.monitoring_retention_hours)
    db.execute(
        delete(MonitoringMetric)
        .where(
            MonitoringMetric.deployment_id == deployment_id,
            MonitoringMetric.recorded_at < cutoff,
        )
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(HealthCheck)
        .where(
            HealthCheck.deployment_id == deployment_id,
            HealthCheck.checked_at < cutoff,
        )
        .execution_options(synchronize_session=False)
    )

    max_keep = settings.monitoring_max_records_per_deployment
    stale_metric_ids = list(
        db.scalars(
            select(MonitoringMetric.metric_id)
            .where(MonitoringMetric.deployment_id == deployment_id)
            .order_by(MonitoringMetric.recorded_at.desc())
            .offset(max_keep)
        ).all()
    )
    if stale_metric_ids:
        db.execute(
            delete(MonitoringMetric)
            .where(MonitoringMetric.metric_id.in_(stale_metric_ids))
            .execution_options(synchronize_session=False)
        )

    stale_check_ids = list(
        db.scalars(
            select(HealthCheck.check_id)
            .where(HealthCheck.deployment_id == deployment_id)
            .order_by(HealthCheck.checked_at.desc())
            .offset(max_keep)
        ).all()
    )
    if stale_check_ids:
        db.execute(
            delete(HealthCheck)
            .where(HealthCheck.check_id.in_(stale_check_ids))
            .execution_options(synchronize_session=False)
        )


def record_monitoring_sample(
    db: Session,
    *,
    deployment: Deployment,
    settings: Settings,
    snapshot: Optional[ContainerTelemetrySnapshot] = None,
) -> tuple[MonitoringMetric, HealthCheck, list[Alert]]:
    """Collect, evaluate, persist, and prune a monitoring sample for a deployment."""
    snap = snapshot or collect_deployment_snapshot(deployment, settings)

    last_health = db.scalar(
        select(HealthCheck)
        .where(HealthCheck.deployment_id == deployment.deployment_id)
        .order_by(HealthCheck.checked_at.desc())
    )
    last_metric = db.scalar(
        select(MonitoringMetric)
        .where(MonitoringMetric.deployment_id == deployment.deployment_id)
        .order_by(MonitoringMetric.recorded_at.desc())
    )

    lookback = max(1, settings.monitoring_sustained_breach_count - 1)
    recent_cpu_samples = list(
        db.scalars(
            select(MonitoringMetric.cpu_percent)
            .where(MonitoringMetric.deployment_id == deployment.deployment_id)
            .order_by(MonitoringMetric.recorded_at.desc())
            .limit(lookback)
        ).all()
    )

    evaluation = evaluate_health(
        deployment_status=deployment.deployment_status,
        container_status=snap.container_status,
        docker_available=snap.docker_available,
        cpu_percent=snap.cpu_percent,
        memory_percent=snap.memory_percent,
        http_ok=snap.http_probe.ok,
        http_status_code=snap.http_probe.status_code,
        http_error=snap.http_probe.error_code,
        docker_health_status=snap.docker_health_status,
        previous_consecutive_failures=last_health.consecutive_failures if last_health else 0,
        recent_cpu_samples=recent_cpu_samples,
        settings=settings,
    )

    now = _utc_now()
    metric = MonitoringMetric(
        application_id=deployment.application_id,
        deployment_id=deployment.deployment_id,
        cpu_percent=snap.cpu_percent,
        memory_usage_bytes=snap.memory_usage_bytes,
        memory_limit_bytes=snap.memory_limit_bytes,
        memory_percent=snap.memory_percent,
        network_rx_bytes=snap.network_rx_bytes,
        network_tx_bytes=snap.network_tx_bytes,
        uptime_seconds=snap.uptime_seconds,
        restart_count=snap.restart_count,
        container_status=snap.container_status,
        exit_code=snap.exit_code,
        health_classification=evaluation.classification,
        health_check_result=evaluation.check_result,
        recorded_at=now,
    )
    health_check = HealthCheck(
        application_id=deployment.application_id,
        deployment_id=deployment.deployment_id,
        container_status=snap.container_status,
        docker_health_status=snap.docker_health_status,
        http_status_code=snap.http_probe.status_code,
        http_response_ms=snap.http_probe.response_ms,
        health_classification=evaluation.classification,
        health_check_result=evaluation.check_result,
        consecutive_failures=evaluation.consecutive_failures,
        details=evaluation.details,
        checked_at=now,
    )

    db.add(metric)
    db.add(health_check)
    db.flush()

    active_alerts = evaluate_and_sync_alerts(
        db,
        deployment=deployment,
        metric=metric,
        evaluation=evaluation,
        http_ok=snap.http_probe.ok,
        previous_restart_count=last_metric.restart_count if last_metric else None,
        docker_available=snap.docker_available,
        settings=settings,
    )

    prune_old_monitoring_records(
        db,
        settings=settings,
        deployment_id=deployment.deployment_id,
    )

    db.commit()
    db.refresh(metric)
    db.refresh(health_check)
    return metric, health_check, active_alerts
