import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class RecoveryAction(str, Enum):
    """Permitted controlled recovery actions for AutoHealCloud deployments."""

    RESTART_CONTAINER = "RESTART_CONTAINER"
    VERIFY_HEALTH = "VERIFY_HEALTH"


class RecoveryEventStatus(str, Enum):
    """Lifecycle states for a self-healing recovery attempt."""

    PENDING = "PENDING"
    RUNNING = "RUNNING"
    RECOVERED = "RECOVERED"
    FAILED = "FAILED"
    BLOCKED = "BLOCKED"


class RecoveryTriggerMode(str, Enum):
    AUTO = "AUTO"
    MANUAL = "MANUAL"


class RecoveryPolicy(Base):
    """Configurable recovery rules and retry/cooldown limits per deployment."""

    __tablename__ = "recovery_policies"
    __table_args__ = (
        Index("ix_recovery_policies_enabled", "enabled", "auto_recovery_enabled"),
    )

    id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
    )
    deployment_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("deployments.deployment_id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    auto_recovery_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    permitted_actions: Mapped[str] = mapped_column(
        String(255),
        nullable=False,
        default=f"{RecoveryAction.RESTART_CONTAINER.value},{RecoveryAction.VERIFY_HEALTH.value}",
    )
    max_retries: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cooldown_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=60)
    verification_timeout_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    last_recovery_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
        onupdate=_utc_now,
    )

    deployment = relationship("Deployment", lazy="joined")

    @property
    def permitted_actions_list(self) -> list[str]:
        return [item.strip() for item in (self.permitted_actions or "").split(",") if item.strip()]


class RecoveryEvent(Base):
    """Audit trail record for every automatic or manual recovery attempt."""

    __tablename__ = "recovery_events"
    __table_args__ = (
        Index("ix_recovery_events_dep_created", "deployment_id", "created_at"),
        Index("ix_recovery_events_status", "status"),
    )

    id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: str(uuid.uuid4()),
    )
    deployment_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("deployments.deployment_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    alert_id: Mapped[Optional[str]] = mapped_column(
        String(36),
        ForeignKey("alerts.alert_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    recovery_action: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=RecoveryEventStatus.PENDING.value,
    )
    trigger_mode: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default=RecoveryTriggerMode.AUTO.value,
    )
    failure_reason: Mapped[str] = mapped_column(Text, nullable=False)
    attempt_number: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    started_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    verification_result: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )

    deployment = relationship("Deployment", lazy="joined")
    alert = relationship("Alert", lazy="joined")
