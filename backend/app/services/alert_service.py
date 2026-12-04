from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models.deployment import Deployment
from app.models.monitoring import Alert, AlertSeverity, AlertType, MonitoringMetric
from app.services.health_service import HealthEvaluation


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _upsert_open_alert(
    db: Session,
    *,
    deployment: Deployment,
    alert_type: str,
    severity: str,
    description: str,
) -> Alert:
    """Create an alert only if no unresolved alert of the same type already exists."""
    existing = db.scalar(
        select(Alert).where(
            Alert.deployment_id == deployment.deployment_id,
            Alert.alert_type == alert_type,
            Alert.resolved.is_(False),
        )
    )
    if existing is not None:
        if existing.severity != severity or existing.description != description:
            existing.severity = severity
            existing.description = description
        return existing

    alert = Alert(
        application_id=deployment.application_id,
        deployment_id=deployment.deployment_id,
        alert_type=alert_type,
        severity=severity,
        description=description,
    )
    db.add(alert)
    return alert


def _resolve_open_alerts(
    db: Session,
    *,
    deployment_id: str,
    alert_type: str,
) -> None:
    open_alerts = list(
        db.scalars(
            select(Alert).where(
                Alert.deployment_id == deployment_id,
                Alert.alert_type == alert_type,
                Alert.resolved.is_(False),
            )
        ).all()
    )
    now = _utc_now()
    for alert in open_alerts:
        alert.resolved = True
        alert.resolved_at = now


def evaluate_and_sync_alerts(
    db: Session,
    *,
    deployment: Deployment,
    metric: MonitoringMetric,
    evaluation: HealthEvaluation,
    http_ok: Optional[bool],
    previous_restart_count: Optional[int],
    docker_available: bool,
    settings: Settings,
) -> list[Alert]:
    """Generate deduplicated alerts for active incidents and auto-resolve recovered ones."""
    if not docker_available:
        return list(
            db.scalars(
                select(Alert).where(
                    Alert.deployment_id == deployment.deployment_id,
                    Alert.resolved.is_(False),
                )
            ).all()
        )

    container_stopped = metric.container_status.lower() in (
        "exited",
        "dead",
        "missing",
        "stopped",
    )

    if container_stopped:
        _upsert_open_alert(
            db,
            deployment=deployment,
            alert_type=AlertType.CONTAINER_STOPPED.value,
            severity=AlertSeverity.CRITICAL.value,
            description=f"Container '{deployment.container_name or deployment.deployment_id}' is {metric.container_status}.",
        )
    else:
        _resolve_open_alerts(
            db,
            deployment_id=deployment.deployment_id,
            alert_type=AlertType.CONTAINER_STOPPED.value,
        )

    # Container restart tracking
    if previous_restart_count is not None and metric.restart_count > previous_restart_count:
        _upsert_open_alert(
            db,
            deployment=deployment,
            alert_type=AlertType.CONTAINER_RESTART.value,
            severity=AlertSeverity.WARNING.value,
            description=(
                f"Container restart count increased from {previous_restart_count} to {metric.restart_count}."
            ),
        )

    # Application HTTP availability & failed health checks
    if not container_stopped and http_ok is False:
        if metric.health_check_result in ("CONNECTION_REFUSED", "TIMEOUT", "UNREACHABLE"):
            _upsert_open_alert(
                db,
                deployment=deployment,
                alert_type=AlertType.APP_UNAVAILABLE.value,
                severity=AlertSeverity.CRITICAL.value
                if evaluation.classification == "CRITICAL"
                else AlertSeverity.WARNING.value,
                description=evaluation.details,
            )
            _resolve_open_alerts(
                db,
                deployment_id=deployment.deployment_id,
                alert_type=AlertType.FAILED_HEALTH_CHECK.value,
            )
        else:
            _upsert_open_alert(
                db,
                deployment=deployment,
                alert_type=AlertType.FAILED_HEALTH_CHECK.value,
                severity=AlertSeverity.CRITICAL.value
                if evaluation.classification == "CRITICAL"
                else AlertSeverity.WARNING.value,
                description=evaluation.details,
            )
            _resolve_open_alerts(
                db,
                deployment_id=deployment.deployment_id,
                alert_type=AlertType.APP_UNAVAILABLE.value,
            )
    elif not container_stopped and http_ok is True:
        _resolve_open_alerts(
            db,
            deployment_id=deployment.deployment_id,
            alert_type=AlertType.APP_UNAVAILABLE.value,
        )
        _resolve_open_alerts(
            db,
            deployment_id=deployment.deployment_id,
            alert_type=AlertType.FAILED_HEALTH_CHECK.value,
        )

    # High CPU alert
    if not container_stopped and metric.cpu_percent >= settings.monitoring_cpu_warning_percent:
        cpu_severity = (
            AlertSeverity.CRITICAL.value
            if evaluation.check_result == "HIGH_CPU_CRITICAL"
            else AlertSeverity.WARNING.value
        )
        _upsert_open_alert(
            db,
            deployment=deployment,
            alert_type=AlertType.HIGH_CPU.value,
            severity=cpu_severity,
            description=f"Container CPU utilization at {metric.cpu_percent:.1f}%.",
        )
    else:
        _resolve_open_alerts(
            db,
            deployment_id=deployment.deployment_id,
            alert_type=AlertType.HIGH_CPU.value,
        )

    # High Memory alert
    if not container_stopped and metric.memory_percent >= settings.monitoring_memory_warning_percent:
        mem_severity = (
            AlertSeverity.CRITICAL.value
            if metric.memory_percent >= settings.monitoring_memory_critical_percent
            else AlertSeverity.WARNING.value
        )
        _upsert_open_alert(
            db,
            deployment=deployment,
            alert_type=AlertType.HIGH_MEMORY.value,
            severity=mem_severity,
            description=f"Container memory utilization at {metric.memory_percent:.1f}%.",
        )
    else:
        _resolve_open_alerts(
            db,
            deployment_id=deployment.deployment_id,
            alert_type=AlertType.HIGH_MEMORY.value,
        )

    db.flush()
    return list(
        db.scalars(
            select(Alert)
            .where(
                Alert.deployment_id == deployment.deployment_id,
                Alert.resolved.is_(False),
            )
            .order_by(Alert.created_at.desc())
        ).all()
    )


def acknowledge_alert(db: Session, *, alert: Alert) -> Alert:
    if not alert.acknowledged:
        alert.acknowledged = True
        alert.acknowledged_at = _utc_now()
        db.commit()
        db.refresh(alert)
    return alert
