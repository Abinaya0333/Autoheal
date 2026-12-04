import logging
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

import docker
from docker.errors import DockerException, NotFound
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models.deployment import Deployment, DeploymentStatus
from app.models.monitoring import (
    Alert,
    AlertType,
    HealthCheck,
    HealthClassification,
    MonitoringMetric,
)
from app.models.self_healing import (
    RecoveryAction,
    RecoveryEvent,
    RecoveryEventStatus,
    RecoveryPolicy,
    RecoveryTriggerMode,
)
from app.services.deployment_service import DeploymentValidationError, sync_nginx_routes, validate_uuid
from app.services.monitoring_service import record_monitoring_sample

logger = logging.getLogger(__name__)

_ALLOWED_ACTIONS = {
    RecoveryAction.RESTART_CONTAINER.value,
    RecoveryAction.VERIFY_HEALTH.value,
}

_recovery_lock = threading.Lock()
_active_recovery_deployments: set[str] = set()


class SelfHealingValidationError(Exception):
    """Raised when a self-healing ID or policy configuration value is invalid."""


class SelfHealingNotFoundError(Exception):
    """Raised when a deployment, policy, or recovery event cannot be found."""


class RecoveryConcurrencyError(Exception):
    """Raised when a recovery operation is already running for the deployment."""


class RecoveryBlockedError(Exception):
    """Raised when policy, retry limits, or cooldown prevent recovery execution."""

    def __init__(self, message: str, event: Optional[RecoveryEvent] = None) -> None:
        super().__init__(message)
        self.event = event


class RecoverySecurityError(Exception):
    """Raised when container ownership or management verification fails."""


@dataclass(frozen=True)
class ConfirmedFailure:
    alert_id: Optional[str]
    failure_reason: str
    recommended_action: str


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def is_recovery_in_progress(deployment_id: str) -> bool:
    with _recovery_lock:
        return deployment_id in _active_recovery_deployments


def _acquire_recovery_slot(deployment_id: str) -> bool:
    with _recovery_lock:
        if deployment_id in _active_recovery_deployments:
            return False
        _active_recovery_deployments.add(deployment_id)
        return True


def _release_recovery_slot(deployment_id: str) -> None:
    with _recovery_lock:
        _active_recovery_deployments.discard(deployment_id)


def validate_permitted_actions(actions: list[str]) -> str:
    if not actions:
        raise SelfHealingValidationError("At least one permitted recovery action is required.")
    normalized: list[str] = []
    for action in actions:
        cleaned = action.strip().upper()
        if cleaned not in _ALLOWED_ACTIONS:
            raise SelfHealingValidationError(
                f"Unsupported recovery action '{action}'. Permitted actions: {sorted(_ALLOWED_ACTIONS)}."
            )
        if cleaned not in normalized:
            normalized.append(cleaned)
    return ",".join(normalized)


def get_or_create_policy(
    db: Session,
    *,
    deployment_id: str,
    settings: Settings,
) -> RecoveryPolicy:
    """Fetch existing RecoveryPolicy for deployment_id or create safe defaults."""
    try:
        norm_dep_id = validate_uuid(deployment_id, "deployment_id")
    except DeploymentValidationError as exc:
        raise SelfHealingValidationError(str(exc)) from exc

    deployment = db.get(Deployment, norm_dep_id)
    if deployment is None:
        raise SelfHealingNotFoundError("Deployment not found.")

    policy = db.scalar(
        select(RecoveryPolicy).where(RecoveryPolicy.deployment_id == norm_dep_id)
    )
    if policy is not None:
        return policy

    policy = RecoveryPolicy(
        deployment_id=norm_dep_id,
        enabled=settings.self_healing_default_enabled,
        auto_recovery_enabled=settings.self_healing_default_auto_recovery,
        permitted_actions=f"{RecoveryAction.RESTART_CONTAINER.value},{RecoveryAction.VERIFY_HEALTH.value}",
        max_retries=settings.self_healing_default_max_retries,
        retry_count=0,
        cooldown_seconds=settings.self_healing_default_cooldown_seconds,
        verification_timeout_seconds=settings.self_healing_default_verification_timeout_seconds,
    )
    db.add(policy)
    db.commit()
    db.refresh(policy)
    return policy


def detect_confirmed_failure(
    *,
    deployment: Deployment,
    metric: MonitoringMetric,
    health_check: HealthCheck,
    active_alerts: list[Alert],
    settings: Settings,
) -> Optional[ConfirmedFailure]:
    """Identify confirmed recoverable deployment failures from Stage 4 telemetry."""
    if deployment.deployment_status == DeploymentStatus.STOPPED.value:
        return None

    classification = health_check.health_classification
    if classification in (
        HealthClassification.HEALTHY.value,
        HealthClassification.UNKNOWN.value,
    ):
        return None

    alert_by_type = {alert.alert_type: alert for alert in active_alerts if not alert.resolved}
    container_state = (metric.container_status or "").lower()

    # 1. Unexpected container stop / exit / missing
    if container_state in ("exited", "dead", "missing", "stopped"):
        alert = alert_by_type.get(AlertType.CONTAINER_STOPPED.value)
        return ConfirmedFailure(
            alert_id=alert.alert_id if alert else None,
            failure_reason=f"Container stopped unexpectedly (state: '{container_state}', exit_code: {metric.exit_code}).",
            recommended_action=RecoveryAction.RESTART_CONTAINER.value,
        )

    # 2. Confirmed consecutive application HTTP / availability failure
    if (
        classification == HealthClassification.CRITICAL.value
        and health_check.consecutive_failures >= settings.monitoring_health_failure_confirmation_count
    ):
        alert = (
            alert_by_type.get(AlertType.APP_UNAVAILABLE.value)
            or alert_by_type.get(AlertType.FAILED_HEALTH_CHECK.value)
        )
        return ConfirmedFailure(
            alert_id=alert.alert_id if alert else None,
            failure_reason=(
                f"Application HTTP health check repeatedly failed "
                f"({health_check.consecutive_failures} consecutive failures: {health_check.health_check_result})."
            ),
            recommended_action=RecoveryAction.RESTART_CONTAINER.value,
        )

    # 3. Sustained critical CPU utilization
    if (
        classification == HealthClassification.CRITICAL.value
        and health_check.health_check_result == "HIGH_CPU_CRITICAL"
    ):
        alert = alert_by_type.get(AlertType.HIGH_CPU.value)
        return ConfirmedFailure(
            alert_id=alert.alert_id if alert else None,
            failure_reason=f"Sustained critical CPU usage ({metric.cpu_percent:.1f}%).",
            recommended_action=RecoveryAction.RESTART_CONTAINER.value,
        )

    # 4. Unexpected restart loop confirmed with critical/repeated restart count
    restart_alert = alert_by_type.get(AlertType.CONTAINER_RESTART.value)
    if restart_alert is not None and (
        classification == HealthClassification.CRITICAL.value
        or metric.restart_count >= settings.monitoring_health_failure_confirmation_count
    ):
        return ConfirmedFailure(
            alert_id=restart_alert.alert_id,
            failure_reason=(
                f"Container restart count increased unexpectedly (restart_count={metric.restart_count})."
            ),
            recommended_action=RecoveryAction.RESTART_CONTAINER.value,
        )

    return None


def _check_policy_eligibility(
    *,
    policy: RecoveryPolicy,
    action: str,
    trigger_mode: str,
    now: datetime,
) -> Optional[str]:
    if not policy.enabled:
        return "Recovery policy is disabled for this deployment."

    if trigger_mode == RecoveryTriggerMode.AUTO.value and not policy.auto_recovery_enabled:
        return "Automatic recovery is disabled by policy; manual recovery required."

    if action not in policy.permitted_actions_list:
        return f"Action '{action}' is not permitted by the deployment recovery policy."

    if policy.retry_count >= policy.max_retries:
        return (
            f"Maximum retry limit reached ({policy.retry_count}/{policy.max_retries}). "
            "Operator intervention required."
        )

    if policy.last_recovery_at is not None:
        elapsed = (now - _ensure_utc(policy.last_recovery_at)).total_seconds()
        if elapsed < policy.cooldown_seconds:
            remaining = max(1, int(policy.cooldown_seconds - elapsed))
            return f"Cooldown active ({remaining}s remaining before next recovery attempt)."

    return None


def _record_blocked_event_if_needed(
    db: Session,
    *,
    deployment_id: str,
    alert_id: Optional[str],
    action: str,
    trigger_mode: str,
    failure_reason: str,
    block_reason: str,
    retry_count: int,
    always_record: bool,
) -> RecoveryEvent:
    if not always_record:
        latest = db.scalar(
            select(RecoveryEvent)
            .where(RecoveryEvent.deployment_id == deployment_id)
            .order_by(RecoveryEvent.created_at.desc())
        )
        if (
            latest is not None
            and latest.status == RecoveryEventStatus.BLOCKED.value
            and latest.error_message == block_reason
        ):
            return latest

    now = _utc_now()
    event = RecoveryEvent(
        deployment_id=deployment_id,
        alert_id=alert_id,
        recovery_action=action,
        status=RecoveryEventStatus.BLOCKED.value,
        trigger_mode=trigger_mode,
        failure_reason=failure_reason,
        attempt_number=retry_count,
        started_at=now,
        completed_at=now,
        verification_result="BLOCKED",
        error_message=block_reason,
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


def _restart_managed_container(deployment: Deployment) -> None:
    """Verify container ownership labels and perform a controlled Docker restart."""
    if not deployment.container_id:
        raise RecoverySecurityError("Deployment has no associated container ID.")

    client: Optional[docker.DockerClient] = None
    try:
        client = docker.from_env()
        client.ping()
        container = client.containers.get(deployment.container_id)
        container.reload()

        labels = container.labels or {}
        if (
            labels.get("autohealcloud.managed") != "true"
            or labels.get("autohealcloud.deployment_id") != deployment.deployment_id
        ):
            raise RecoverySecurityError(
                "Container ownership verification failed: missing AutoHealCloud management labels."
            )

        container.restart(timeout=10)
        container.reload()
        if container.status != "running":
            raise RuntimeError(f"Container status after restart is '{container.status}', expected 'running'.")
    except NotFound as exc:
        raise RuntimeError("Associated container no longer exists on Docker host.") from exc
    except DockerException as exc:
        raise RuntimeError(f"Docker daemon error during container restart: {exc}") from exc
    finally:
        if client is not None:
            client.close()


def _verify_recovery_health(
    db: Session,
    *,
    deployment: Deployment,
    timeout_seconds: int,
    settings: Settings,
) -> tuple[bool, str, Optional[str]]:
    """Poll Stage 4 health verification until HEALTHY or verification window expires."""
    poll_interval = 0.25 if timeout_seconds <= 3 else 1.0
    time.sleep(min(0.4, poll_interval))
    deadline = time.monotonic() + timeout_seconds

    last_classification = HealthClassification.UNKNOWN.value
    last_detail: Optional[str] = None

    while True:
        _, health_check, _ = record_monitoring_sample(
            db,
            deployment=deployment,
            settings=settings,
        )
        last_classification = health_check.health_classification
        last_detail = health_check.details

        if (
            health_check.health_classification == HealthClassification.HEALTHY.value
            and (health_check.container_status or "").lower() == "running"
        ):
            return True, HealthClassification.HEALTHY.value, None

        if time.monotonic() >= deadline:
            break

        remaining = deadline - time.monotonic()
        time.sleep(min(poll_interval, max(0.05, remaining)))

    return False, last_classification, last_detail or "Health verification timed out."


def execute_recovery(
    db: Session,
    *,
    deployment_id: str,
    action: str,
    trigger_mode: str,
    failure_reason: str,
    settings: Settings,
    alert_id: Optional[str] = None,
) -> RecoveryEvent:
    """Execute an approved self-healing recovery action with full locking and verification."""
    try:
        norm_dep_id = validate_uuid(deployment_id, "deployment_id")
    except DeploymentValidationError as exc:
        raise SelfHealingValidationError(str(exc)) from exc

    cleaned_action = (action or "").strip().upper()
    if cleaned_action not in _ALLOWED_ACTIONS:
        raise SelfHealingValidationError(
            f"Unsupported recovery action '{action}'. Permitted actions: {sorted(_ALLOWED_ACTIONS)}."
        )

    deployment = db.get(Deployment, norm_dep_id)
    if deployment is None:
        raise SelfHealingNotFoundError("Deployment not found.")

    policy = get_or_create_policy(db, deployment_id=norm_dep_id, settings=settings)

    if not _acquire_recovery_slot(norm_dep_id):
        raise RecoveryConcurrencyError(
            "A recovery operation is already in progress for this deployment."
        )

    try:
        in_flight = db.scalar(
            select(RecoveryEvent).where(
                RecoveryEvent.deployment_id == norm_dep_id,
                RecoveryEvent.status.in_(
                    [RecoveryEventStatus.PENDING.value, RecoveryEventStatus.RUNNING.value]
                ),
            )
        )
        if in_flight is not None:
            raise RecoveryConcurrencyError(
                "A recovery operation is already in progress for this deployment."
            )

        now = _utc_now()
        block_reason = _check_policy_eligibility(
            policy=policy,
            action=cleaned_action,
            trigger_mode=trigger_mode,
            now=now,
        )
        if block_reason is not None:
            blocked_event = _record_blocked_event_if_needed(
                db,
                deployment_id=norm_dep_id,
                alert_id=alert_id,
                action=cleaned_action,
                trigger_mode=trigger_mode,
                failure_reason=failure_reason,
                block_reason=block_reason,
                retry_count=policy.retry_count,
                always_record=(trigger_mode == RecoveryTriggerMode.MANUAL.value),
            )
            raise RecoveryBlockedError(block_reason, event=blocked_event)

        if deployment.deployment_status == DeploymentStatus.STOPPED.value and trigger_mode == RecoveryTriggerMode.AUTO.value:
            blocked_event = _record_blocked_event_if_needed(
                db,
                deployment_id=norm_dep_id,
                alert_id=alert_id,
                action=cleaned_action,
                trigger_mode=trigger_mode,
                failure_reason=failure_reason,
                block_reason="Deployment was manually stopped; automatic recovery skipped.",
                retry_count=policy.retry_count,
                always_record=False,
            )
            raise RecoveryBlockedError(
                "Deployment was manually stopped; automatic recovery skipped.",
                event=blocked_event,
            )

        attempt_num = policy.retry_count + 1
        event = RecoveryEvent(
            deployment_id=norm_dep_id,
            alert_id=alert_id,
            recovery_action=cleaned_action,
            status=RecoveryEventStatus.PENDING.value,
            trigger_mode=trigger_mode,
            failure_reason=failure_reason,
            attempt_number=attempt_num,
        )
        db.add(event)
        db.commit()
        db.refresh(event)

        # Transition to RUNNING and consume retry/cooldown slot
        event.status = RecoveryEventStatus.RUNNING.value
        event.started_at = _utc_now()
        policy.retry_count = attempt_num
        policy.last_recovery_at = event.started_at
        db.commit()

        try:
            if cleaned_action == RecoveryAction.RESTART_CONTAINER.value:
                _restart_managed_container(deployment)
            elif cleaned_action == RecoveryAction.VERIFY_HEALTH.value:
                pass

            recovered, verification_result, verify_error = _verify_recovery_health(
                db,
                deployment=deployment,
                timeout_seconds=policy.verification_timeout_seconds,
                settings=settings,
            )

            event.completed_at = _utc_now()
            event.verification_result = verification_result
            if recovered:
                event.status = RecoveryEventStatus.RECOVERED.value
                event.error_message = None
                deployment.deployment_status = DeploymentStatus.RUNNING.value
                deployment.started_at = event.completed_at
                deployment.stopped_at = None
                deployment.deployment_error_summary = None
                sync_nginx_routes(db, settings)
            else:
                event.status = RecoveryEventStatus.FAILED.value
                event.error_message = (
                    f"Health verification failed ({verification_result}): {verify_error}"
                )
        except Exception as exc:
            logger.warning("Recovery event %s failed for deployment %s: %s", event.id, norm_dep_id, exc)
            event.status = RecoveryEventStatus.FAILED.value
            event.completed_at = _utc_now()
            event.verification_result = "EXECUTION_ERROR"
            event.error_message = str(exc)

        db.commit()
        db.refresh(event)
        return event
    finally:
        _release_recovery_slot(norm_dep_id)


def evaluate_and_trigger_auto_recovery(
    db: Session,
    *,
    deployment_id: str,
    settings: Settings,
) -> Optional[RecoveryEvent]:
    """Inspect latest Stage 4 telemetry for a deployment and execute auto-recovery if confirmed."""
    deployment = db.get(Deployment, deployment_id)
    if deployment is None:
        return None

    latest_metric = db.scalar(
        select(MonitoringMetric)
        .where(MonitoringMetric.deployment_id == deployment_id)
        .order_by(MonitoringMetric.recorded_at.desc())
    )
    latest_health = db.scalar(
        select(HealthCheck)
        .where(HealthCheck.deployment_id == deployment_id)
        .order_by(HealthCheck.checked_at.desc())
    )
    if latest_metric is None or latest_health is None:
        return None

    active_alerts = list(
        db.scalars(
            select(Alert).where(
                Alert.deployment_id == deployment_id,
                Alert.resolved.is_(False),
            )
        ).all()
    )

    confirmed = detect_confirmed_failure(
        deployment=deployment,
        metric=latest_metric,
        health_check=latest_health,
        active_alerts=active_alerts,
        settings=settings,
    )
    if confirmed is None:
        return None

    try:
        return execute_recovery(
            db,
            deployment_id=deployment_id,
            action=confirmed.recommended_action,
            trigger_mode=RecoveryTriggerMode.AUTO.value,
            failure_reason=confirmed.failure_reason,
            settings=settings,
            alert_id=confirmed.alert_id,
        )
    except (RecoveryConcurrencyError, RecoveryBlockedError) as exc:
        logger.info("Auto-recovery skipped/blocked for %s: %s", deployment_id, exc)
        return getattr(exc, "event", None)
