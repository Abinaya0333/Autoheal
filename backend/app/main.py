from contextlib import asynccontextmanager
import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.applications import router as applications_router
from app.api.routes.builds import applications_build_router, builds_router
from app.api.routes.deployments import applications_deploy_router, deployments_router
from app.api.routes.health import router as health_router
from app.api.routes.monitoring import monitoring_router
from app.api.routes.proxy import proxy_router
from app.api.routes.self_healing import self_healing_router
from app.core.config import get_settings
from app.core.database import init_db
from app.core.errors import register_exception_handlers
from app.services.monitoring_hub import monitoring_hub


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize application resources on startup and stop collectors on shutdown."""
    init_db()
    try:
        yield
    finally:
        await monitoring_hub.shutdown()


def create_app() -> FastAPI:
    """Create and configure the FastAPI application instance."""
    settings = get_settings()

    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )

    app = FastAPI(
        title=settings.app_name,
        version="0.6.0",
        description="AutoHealCloud self-hosted mini-cloud platform API (Stage 5).",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    register_exception_handlers(app)
    app.include_router(health_router, prefix="/api")
    app.include_router(applications_router, prefix="/api")
    app.include_router(applications_build_router, prefix="/api")
    app.include_router(builds_router, prefix="/api")
    app.include_router(applications_deploy_router, prefix="/api")
    app.include_router(deployments_router, prefix="/api")
    app.include_router(monitoring_router, prefix="/api")
    app.include_router(self_healing_router, prefix="/api")
    app.include_router(proxy_router)

    return app


app = create_app()
