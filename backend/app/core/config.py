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
    public_base_url: str = Field(default="http://127.0.0.1:8000")
    cors_origins: str = Field(default="http://localhost:5173,http://127.0.0.1:5173")

    workspace_root: Optional[str] = Field(default=None)
    git_timeout_seconds: int = Field(default=60, ge=5, le=300)
    build_timeout_seconds: int = Field(default=180, ge=15, le=900)
    build_memory_limit: str = Field(default="512m")
    build_nano_cpus: int = Field(default=1_000_000_000, ge=250_000_000, le=4_000_000_000)
    build_pids_limit: int = Field(default=128, ge=32, le=512)

    deploy_port_min: int = Field(default=18000, ge=1024, le=65000)
    deploy_port_max: int = Field(default=18999, ge=1024, le=65535)
    deploy_memory_limit: str = Field(default="256m")
    deploy_nano_cpus: int = Field(default=500_000_000, ge=100_000_000, le=4_000_000_000)
    deploy_pids_limit: int = Field(default=64, ge=16, le=512)
    deploy_network_name: str = Field(default="autohealcloud_apps_net")
    nginx_generated_dir: Optional[str] = Field(default=None)

    # Stage 4: Monitoring, Health Intelligence, Retention & Security
    monitoring_api_token: Optional[str] = Field(default=None)
    monitoring_interval_seconds: int = Field(default=5, ge=2, le=60)
    monitoring_retention_hours: int = Field(default=24, ge=1, le=720)
    monitoring_max_records_per_deployment: int = Field(default=500, ge=20, le=10000)
    monitoring_rate_limit_per_minute: int = Field(default=120, ge=10, le=5000)
    monitoring_cpu_warning_percent: float = Field(default=70.0, ge=1.0, le=100.0)
    monitoring_cpu_critical_percent: float = Field(default=90.0, ge=1.0, le=100.0)
    monitoring_memory_warning_percent: float = Field(default=75.0, ge=1.0, le=100.0)
    monitoring_memory_critical_percent: float = Field(default=90.0, ge=1.0, le=100.0)
    monitoring_sustained_breach_count: int = Field(default=3, ge=1, le=20)
    monitoring_health_failure_confirmation_count: int = Field(default=2, ge=1, le=10)

    # Stage 5: Automated Self-Healing Policy Defaults
    self_healing_default_enabled: bool = Field(default=True)
    self_healing_default_auto_recovery: bool = Field(default=True)
    self_healing_default_max_retries: int = Field(default=3, ge=1, le=10)
    self_healing_default_cooldown_seconds: int = Field(default=60, ge=10, le=3600)
    self_healing_default_verification_timeout_seconds: int = Field(default=15, ge=2, le=120)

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
    def resolved_nginx_generated_dir(self) -> Path:
        """Return directory for generated Nginx runtime upstream snippets."""
        if self.nginx_generated_dir:
            return Path(self.nginx_generated_dir).resolve()
        return (ROOT_DIR / "infrastructure" / "nginx" / "generated").resolve()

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
