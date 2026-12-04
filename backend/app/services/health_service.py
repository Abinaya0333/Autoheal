from dataclasses import dataclass
from typing import Optional

from app.core.config import Settings
from app.models.deployment import DeploymentStatus
from app.models.monitoring import HealthClassification


@dataclass(frozen=True)
class HealthEvaluation:
    classification: str
    check_result: str
    consecutive_failures: int
    details: str


def evaluate_health(
    *,
    deployment_status: str,
    container_status: str,
    docker_available: bool,
    cpu_percent: float,
    memory_percent: float,
    http_ok: Optional[bool],
    http_status_code: Optional[int],
    http_error: Optional[str],
    docker_health_status: Optional[str],
    previous_consecutive_failures: int,
    recent_cpu_samples: list[float],
    settings: Settings,
) -> HealthEvaluation:
    """Classify container & application health using confirmation counts and thresholds."""
    if not docker_available:
        return HealthEvaluation(
            classification=HealthClassification.UNKNOWN.value,
            check_result="DOCKER_UNAVAILABLE",
            consecutive_failures=previous_consecutive_failures,
            details="Docker daemon is unavailable; live container health cannot be verified.",
        )

    normalized_container = (container_status or "unknown").lower()
    if normalized_container in ("exited", "dead", "missing", "stopped"):
        reason = (
            "CONTAINER_STOPPED"
            if deployment_status == DeploymentStatus.STOPPED.value
            else "CONTAINER_UNAVAILABLE"
        )
        return HealthEvaluation(
            classification=HealthClassification.CRITICAL.value,
            check_result=reason,
            consecutive_failures=previous_consecutive_failures + 1,
            details=f"Container state is '{normalized_container}'.",
        )

    if normalized_container != "running":
        return HealthEvaluation(
            classification=HealthClassification.WARNING.value,
            check_result=f"CONTAINER_{normalized_container.upper()}",
            consecutive_failures=previous_consecutive_failures,
            details=f"Container is currently in '{normalized_container}' state.",
        )

    # Check application HTTP probe & Docker HEALTHCHECK
    if http_ok is False or docker_health_status == "unhealthy":
        failures = previous_consecutive_failures + 1
        if http_status_code is not None and http_status_code >= 500:
            code_label = f"HTTP_ERROR_{http_status_code}"
        elif http_error:
            code_label = http_error
        elif docker_health_status == "unhealthy":
            code_label = "DOCKER_HEALTHCHECK_UNHEALTHY"
        else:
            code_label = "HTTP_HEALTH_FAILED"

        if failures >= settings.monitoring_health_failure_confirmation_count:
            return HealthEvaluation(
                classification=HealthClassification.CRITICAL.value,
                check_result=code_label,
                consecutive_failures=failures,
                details=(
                    f"Application health check failed ({failures} consecutive failures): {code_label}."
                ),
            )

        return HealthEvaluation(
            classification=HealthClassification.WARNING.value,
            check_result=code_label,
            consecutive_failures=failures,
            details=(
                f"Transient health check failure ({failures}/"
                f"{settings.monitoring_health_failure_confirmation_count} before CRITICAL): {code_label}."
            ),
        )

    # Evaluate memory thresholds
    mem_level: Optional[str] = None
    mem_code: Optional[str] = None
    mem_detail: Optional[str] = None
    if memory_percent >= settings.monitoring_memory_critical_percent:
        mem_level = HealthClassification.CRITICAL.value
        mem_code = "HIGH_MEMORY_CRITICAL"
        mem_detail = (
            f"Memory usage {memory_percent:.1f}% exceeded critical threshold "
            f"({settings.monitoring_memory_critical_percent:.1f}%)."
        )
    elif memory_percent >= settings.monitoring_memory_warning_percent:
        mem_level = HealthClassification.WARNING.value
        mem_code = "HIGH_MEMORY_WARNING"
        mem_detail = (
            f"Memory usage {memory_percent:.1f}% exceeded warning threshold "
            f"({settings.monitoring_memory_warning_percent:.1f}%)."
        )

    # Evaluate CPU thresholds with sustained-breach confirmation for CRITICAL
    cpu_level: Optional[str] = None
    cpu_code: Optional[str] = None
    cpu_detail: Optional[str] = None
    if cpu_percent >= settings.monitoring_cpu_critical_percent:
        cpu_series = [cpu_percent] + list(recent_cpu_samples)
        consecutive_critical = 0
        for sample_cpu in cpu_series:
            if sample_cpu >= settings.monitoring_cpu_critical_percent:
                consecutive_critical += 1
            else:
                break

        if consecutive_critical >= settings.monitoring_sustained_breach_count:
            cpu_level = HealthClassification.CRITICAL.value
            cpu_code = "HIGH_CPU_CRITICAL"
            cpu_detail = (
                f"Sustained high CPU {cpu_percent:.1f}% for {consecutive_critical} consecutive samples "
                f"(threshold {settings.monitoring_cpu_critical_percent:.1f}%)."
            )
        else:
            cpu_level = HealthClassification.WARNING.value
            cpu_code = "HIGH_CPU_WARNING"
            cpu_detail = (
                f"CPU spike {cpu_percent:.1f}% ({consecutive_critical}/"
                f"{settings.monitoring_sustained_breach_count} samples before CRITICAL)."
            )
    elif cpu_percent >= settings.monitoring_cpu_warning_percent:
        cpu_level = HealthClassification.WARNING.value
        cpu_code = "HIGH_CPU_WARNING"
        cpu_detail = (
            f"CPU usage {cpu_percent:.1f}% exceeded warning threshold "
            f"({settings.monitoring_cpu_warning_percent:.1f}%)."
        )

    if mem_level == HealthClassification.CRITICAL.value:
        return HealthEvaluation(
            classification=mem_level,
            check_result=mem_code,
            consecutive_failures=0,
            details=mem_detail,
        )
    if cpu_level == HealthClassification.CRITICAL.value:
        return HealthEvaluation(
            classification=cpu_level,
            check_result=cpu_code,
            consecutive_failures=0,
            details=cpu_detail,
        )
    if mem_level == HealthClassification.WARNING.value:
        return HealthEvaluation(
            classification=mem_level,
            check_result=mem_code,
            consecutive_failures=0,
            details=mem_detail,
        )
    if cpu_level == HealthClassification.WARNING.value:
        return HealthEvaluation(
            classification=cpu_level,
            check_result=cpu_code,
            consecutive_failures=0,
            details=cpu_detail,
        )

    return HealthEvaluation(
        classification=HealthClassification.HEALTHY.value,
        check_result="PASS",
        consecutive_failures=0,
        details="Container resources and application HTTP check are healthy.",
    )
