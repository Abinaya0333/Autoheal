import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class HealthClassification(str, Enum):
    """Health evaluation categories for deployed containers."""

    HEALTHY = "HEALTHY"
    WARNING = "WARNING"
    CRITICAL = "CRITICAL"
    UNKNOWN = "UNKNOWN"


class AlertSeverity(str, Enum):
    WARNING = "WARNING"
    CRITICAL = "CRITICAL"


class AlertType(str, Enum):
    HIGH_CPU = "HIGH_CPU"
    HIGH_MEMORY = "HIGH_MEMORY"
    APP_UNAVAILABLE = "APP_UNAVAILABLE"
    CONTAINER_STOPPED = "CONTAINER_STOPPED"
    CONTAINER_RESTART = "CONTAINER_RESTART"
    FAILED_HEALTH_CHECK = "FAILED_HEALTH_CHECK"


class MonitoringMetric(Base):
    """Time-series resource and state snapshot collected from Docker and HTTP probes."""

    __tablename__ = "monitoring_metrics"
    __table_args__ = (
        Index("ix_monitoring_metrics_dep_time", "deployment_id", "recorded_at"),
        Index("ix_monitoring_metrics_recorded_at", "recorded_at"),
    )

    metric_id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
    )
    application_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("applications.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    deployment_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("deployments.deployment_id", ondelete="CASCADE"),
        nullable=False,
    )
    cpu_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    memory_usage_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    memory_limit_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    memory_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    network_rx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    network_tx_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    uptime_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    restart_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    container_status: Mapped[str] = mapped_column(String(32), nullable=False)
    exit_code: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    health_classification: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default=HealthClassification.UNKNOWN.value,
    )
    health_check_result: Mapped[str] = mapped_column(String(64), nullable=False)
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )


class HealthCheck(Base):
    """Detailed health probe record evaluating Docker state and HTTP responsiveness."""

    __tablename__ = "health_checks"
    __table_args__ = (
        Index("ix_health_checks_dep_time", "deployment_id", "checked_at"),
        Index("ix_health_checks_checked_at", "checked_at"),
    )

    check_id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
    )
    application_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("applications.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    deployment_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("deployments.deployment_id", ondelete="CASCADE"),
        nullable=False,
    )
    container_status: Mapped[str] = mapped_column(String(32), nullable=False)
    docker_health_status: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    http_status_code: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    http_response_ms: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    health_classification: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default=HealthClassification.UNKNOWN.value,
    )
    health_check_result: Mapped[str] = mapped_column(String(64), nullable=False)
    consecutive_failures: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    details: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    checked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )


class Alert(Base):
    """Incident alert generated for sustained resource pressure, crashes, or health failures."""

    __tablename__ = "alerts"
    __table_args__ = (
        Index("ix_alerts_dep_type_resolved", "deployment_id", "alert_type", "resolved"),
    )

    alert_id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
    )
    application_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("applications.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    deployment_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("deployments.deployment_id", ondelete="CASCADE"),
        nullable=False,
    )
    alert_type: Mapped[str] = mapped_column(String(64), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    acknowledged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    acknowledged_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )
