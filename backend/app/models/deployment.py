import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class DeploymentStatus(str, Enum):
    """Lifecycle states for a deployed application container."""

    PENDING = "PENDING"
    DEPLOYING = "DEPLOYING"
    RUNNING = "RUNNING"
    STOPPED = "STOPPED"
    FAILED = "FAILED"


class Deployment(Base):
    """Persisted runtime deployment record associated with an application and build."""

    __tablename__ = "deployments"

    deployment_id: Mapped[str] = mapped_column(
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
    build_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("builds.build_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    container_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    container_name: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    deployment_status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=DeploymentStatus.PENDING.value,
    )
    assigned_port: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    application_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )
    started_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    stopped_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    deployment_error_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
