import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.models.application import Application
from app.models.build import Build, BuildStatus
from app.schemas.build import (
    BuildListResponse,
    BuildResponse,
    ProjectInspectionResponse,
)
from app.services.docker_builder import run_isolated_docker_build
from app.services.github_service import resolve_workspace_dir, verify_cloned_workspace
from app.services.project_inspector import inspect_workspace

applications_build_router = APIRouter(prefix="/applications", tags=["builds"])
builds_router = APIRouter(prefix="/builds", tags=["builds"])


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _validate_uuid(raw_id: str, label: str) -> str:
    try:
        return str(uuid.UUID(raw_id))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {label} format.",
        ) from exc


def _get_registered_app(application_id: str, db: Session) -> Application:
    normalized_id = _validate_uuid(application_id, "application_id")
    application = db.get(Application, normalized_id)
    if application is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found.",
        )
    return application


def _get_app_and_workspace(
    application_id: str,
    db: Session,
    settings: Settings,
) -> tuple[Application, Path]:
    application = _get_registered_app(application_id, db)
    if not verify_cloned_workspace(settings, application.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cloned workspace for this application was not found.",
        )
    return application, resolve_workspace_dir(settings, application.id)


@applications_build_router.post(
    "/{application_id}/inspect",
    response_model=ProjectInspectionResponse,
    summary="Inspect a cloned application repository and detect framework/build config",
)
def inspect_application(
    application_id: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ProjectInspectionResponse:
    """Statically inspect the application's cloned workspace without executing code."""
    application, workspace_dir = _get_app_and_workspace(application_id, db, settings)
    result = inspect_workspace(workspace_dir)

    return ProjectInspectionResponse(
        application_id=application.id,
        supported=result.supported,
        detected_framework=result.detected_framework,
        package_manager=result.package_manager,
        install_command=result.install_command,
        build_command=result.build_command,
        requires_build_step=result.requires_build_step,
        detected_files=result.detected_files,
        metadata=result.metadata,
        warnings=result.warnings,
        errors=result.errors,
    )


@applications_build_router.post(
    "/{application_id}/build",
    response_model=BuildResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Inspect and build a registered application inside an isolated Docker container",
)
def build_application(
    application_id: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Build:
    """Create a build record, inspect manifests, and run an isolated Docker build."""
    application, workspace_dir = _get_app_and_workspace(application_id, db, settings)

    build = Build(
        application_id=application.id,
        build_status=BuildStatus.PENDING.value,
    )
    db.add(build)
    db.commit()
    db.refresh(build)

    # Transition: PENDING -> INSPECTING
    build.build_status = BuildStatus.INSPECTING.value
    build.build_started_at = _utc_now()
    db.commit()

    inspection = inspect_workspace(workspace_dir)
    build.detected_framework = inspection.detected_framework
    build.package_manager = inspection.package_manager

    if not inspection.supported or inspection.build_config is None:
        build.build_status = BuildStatus.FAILED.value
        build.build_completed_at = _utc_now()
        build.build_error_summary = (
            "; ".join(inspection.errors)
            or "Repository configuration is unsupported or incomplete."
        )
        db.commit()
        db.refresh(build)
        return build

    # Transition: INSPECTING -> BUILDING
    build.build_status = BuildStatus.BUILDING.value
    db.commit()

    build_result = run_isolated_docker_build(
        build_id=build.build_id,
        application_id=application.id,
        workspace_dir=workspace_dir,
        build_config=inspection.build_config,
        settings=settings,
    )

    build.build_completed_at = _utc_now()
    if build_result.success:
        build.build_status = BuildStatus.SUCCESS.value
        build.build_error_summary = None
    else:
        build.build_status = BuildStatus.FAILED.value
        build.build_error_summary = (
            build_result.error_summary or "Build failed without diagnostic output."
        )

    db.commit()
    db.refresh(build)
    return build


@applications_build_router.get(
    "/{application_id}/builds",
    response_model=BuildListResponse,
    summary="List build history for a registered application",
)
def list_application_builds(
    application_id: str,
    db: Session = Depends(get_db),
) -> BuildListResponse:
    """Retrieve build execution records for an application ordered newest first."""
    application = _get_registered_app(application_id, db)
    items = list(
        db.scalars(
            select(Build)
            .where(Build.application_id == application.id)
            .order_by(Build.created_at.desc())
        ).all()
    )
    return BuildListResponse(application_id=application.id, items=items, total=len(items))


@builds_router.get(
    "/{build_id}",
    response_model=BuildResponse,
    summary="Get build details by build ID",
)
def get_build(build_id: str, db: Session = Depends(get_db)) -> Build:
    """Retrieve a single build record by build_id."""
    normalized_id = _validate_uuid(build_id, "build_id")
    build = db.get(Build, normalized_id)
    if build is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Build not found.",
        )
    return build
