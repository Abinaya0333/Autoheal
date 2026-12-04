import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class BuildStatus(str, Enum):
    """Lifecycle states for an automated application build."""

    PENDING = "PENDING"
    INSPECTING = "INSPECTING"
    BUILDING = "BUILDING"
    SUCCESS = "SUCCESS"
    FAILED = "FAILED"


class Build(Base):
    """Persisted build execution record associated with a registered application."""

    __tablename__ = "builds"

    build_id: Mapped[str] = mapped_column(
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
    detected_framework: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    package_manager: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    image_tag: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    build_status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=BuildStatus.PENDING.value,
    )
    build_started_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    build_completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    build_error_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
    )
