from functools import lru_cache
from pathlib import Path
from typing import List, Optional
from urllib.parse import quote_plus

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
ROOT_DIR = BACKEND_DIR.parent


class Settings(BaseSettings):
    """Application settings loaded from environment variables without hardcoded secrets."""

    model_config = SettingsConfigDict(
        env_file=(str(ROOT_DIR / ".env"), str(BACKEND_DIR / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_env: str = Field(default="development")
    app_name: str = Field(default="AutoHealCloud")
    service_name: str = Field(default="auto-heal-cloud")
    log_level: str = Field(default="INFO")

    api_host: str = Field(default="127.0.0.1")
    api_port: int = Field(default=8000)
    cors_origins: str = Field(default="http://localhost:5173,http://127.0.0.1:5173")

    workspace_root: Optional[str] = Field(default=None)
    git_timeout_seconds: int = Field(default=60, ge=5, le=300)
    build_timeout_seconds: int = Field(default=180, ge=15, le=900)
    build_memory_limit: str = Field(default="512m")
    build_nano_cpus: int = Field(default=1_000_000_000, ge=250_000_000, le=4_000_000_000)
    build_pids_limit: int = Field(default=128, ge=32, le=512)

    postgres_host: Optional[str] = Field(default=None)
    postgres_port: int = Field(default=5432)
    postgres_db: Optional[str] = Field(default=None)
    postgres_user: Optional[str] = Field(default=None)
    postgres_password: Optional[str] = Field(default=None)
    database_url: Optional[str] = Field(default=None)

    @property
    def resolved_workspace_root(self) -> Path:
        """Return the resolved root directory for isolated cloned repositories."""
        if self.workspace_root:
            return Path(self.workspace_root).resolve()
        return (ROOT_DIR / "workspaces").resolve()

    @property
    def cors_origin_list(self) -> List[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def sqlalchemy_database_url(self) -> Optional[str]:
        """Build SQLAlchemy URL from explicit DATABASE_URL or POSTGRES_* env vars."""
        if self.database_url:
            return self.database_url

        if all([self.postgres_host, self.postgres_db, self.postgres_user, self.postgres_password]):
            user = quote_plus(self.postgres_user)
            password = quote_plus(self.postgres_password)
            return (
                f"postgresql+psycopg://{user}:{password}"
                f"@{self.postgres_host}:{self.postgres_port}/{self.postgres_db}"
            )

        return None


@lru_cache
def get_settings() -> Settings:
    return Settings()
