import logging
from typing import Generator, Optional

from sqlalchemy import Engine, create_engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class DatabaseConfigurationError(RuntimeError):
    """Raised when the database connection is not configured or unavailable."""


class Base(DeclarativeBase):
    """Base class for SQLAlchemy ORM models."""


_engine: Optional[Engine] = None
_session_factory: Optional[sessionmaker[Session]] = None


def reset_db_state() -> None:
    """Reset cached engine and session factory (used when configuration changes or in tests)."""
    global _engine, _session_factory
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _session_factory = None


def get_engine() -> Engine:
    """Create or return the lazily initialized SQLAlchemy engine."""
    global _engine
    if _engine is not None:
        return _engine

    settings = get_settings()
    db_url = settings.sqlalchemy_database_url
    if not db_url:
        raise DatabaseConfigurationError(
            "Database configuration is incomplete. Set DATABASE_URL or POSTGRES_HOST, "
            "POSTGRES_DB, POSTGRES_USER, and POSTGRES_PASSWORD in your environment."
        )

    _engine = create_engine(
        db_url,
        pool_pre_ping=True,
        future=True,
    )
    return _engine


def get_session_factory() -> sessionmaker[Session]:
    """Return a configured SQLAlchemy sessionmaker."""
    global _session_factory
    if _session_factory is None:
        _session_factory = sessionmaker(
            bind=get_engine(),
            autocommit=False,
            autoflush=False,
            class_=Session,
        )
    return _session_factory


def init_db() -> None:
    """Initialize database schema tables when a database URL is configured."""
    settings = get_settings()
    if not settings.sqlalchemy_database_url:
        logger.info("Database URL not configured; skipping automatic schema initialization.")
        return

    # Import models so Base.metadata registers all ORM tables before create_all.
    import app.models  # noqa: F401

    try:
        Base.metadata.create_all(bind=get_engine())
    except SQLAlchemyError as exc:
        logger.warning("Database schema initialization failed: %s", exc)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a database session."""
    session_local = get_session_factory()
    db = session_local()
    try:
        yield db
    finally:
        db.close()
