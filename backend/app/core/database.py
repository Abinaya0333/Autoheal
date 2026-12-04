from typing import Generator, Optional

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import get_settings


class Base(DeclarativeBase):
    """Base class for future SQLAlchemy ORM models."""


_engine: Optional[Engine] = None
_session_factory: Optional[sessionmaker[Session]] = None


def get_engine() -> Engine:
    """Create or return the lazily initialized SQLAlchemy engine."""
    global _engine
    if _engine is not None:
        return _engine

    settings = get_settings()
    db_url = settings.sqlalchemy_database_url
    if not db_url:
        raise RuntimeError(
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


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a database session."""
    session_local = get_session_factory()
    db = session_local()
    try:
        yield db
    finally:
        db.close()
