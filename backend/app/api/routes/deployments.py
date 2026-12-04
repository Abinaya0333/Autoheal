from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.models.application import Application
from app.models.deployment import Deployment
from app.schemas.deployment import (
    DeleteDeploymentResponse,
    DeployApplicationRequest,
    DeploymentListResponse,
    DeploymentResponse,
)
from app.services.deployment_service import (
    DeploymentNotFoundError,
    DeploymentOperationError,
    DeploymentValidationError,
    DuplicateActiveDeploymentError,
    InvalidBuildStateError,
    delete_deployment,
    deploy_application,
    restart_deployment,
    stop_deployment,
    validate_uuid,
)

applications_deploy_router = APIRouter(prefix="/applications", tags=["deployments"])
deployments_router = APIRouter(prefix="/deployments", tags=["deployments"])

_ERROR_STATUS = {
    DeploymentValidationError: status.HTTP_400_BAD_REQUEST,
    InvalidBuildStateError: status.HTTP_400_BAD_REQUEST,
    DeploymentNotFoundError: status.HTTP_404_NOT_FOUND,
    DuplicateActiveDeploymentError: status.HTTP_409_CONFLICT,
    DeploymentOperationError: status.HTTP_503_SERVICE_UNAVAILABLE,
}


def _raise_http(exc: Exception) -> None:
    code = _ERROR_STATUS.get(type(exc), status.HTTP_500_INTERNAL_SERVER_ERROR)
    raise HTTPException(status_code=code, detail=str(exc)) from exc


@applications_deploy_router.post(
    "/{application_id}/deploy",
    response_model=DeploymentResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Deploy a successfully built application into a running Docker container",
)
def deploy_registered_application(
    application_id: str,
    payload: Optional[DeployApplicationRequest] = Body(default=None),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Deployment:
    """Build a persistent image if needed and launch an isolated application container."""
    try:
        return deploy_application(
            application_id=application_id,
            build_id=payload.build_id if payload else None,
            db=db,
            settings=settings,
        )
    except (
        DeploymentValidationError,
        InvalidBuildStateError,
        DeploymentNotFoundError,
        DuplicateActiveDeploymentError,
        DeploymentOperationError,
    ) as exc:
        _raise_http(exc)


@applications_deploy_router.get(
    "/{application_id}/deployments",
    response_model=DeploymentListResponse,
    summary="List deployment history for an application",
)
def list_application_deployments(
    application_id: str,
    db: Session = Depends(get_db),
) -> DeploymentListResponse:
    """Retrieve deployments for a registered application ordered newest first."""
    try:
        norm_app_id = validate_uuid(application_id, "application_id")
    except DeploymentValidationError as exc:
        _raise_http(exc)

    if db.get(Application, norm_app_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found.",
        )

    items = list(
        db.scalars(
            select(Deployment)
            .where(Deployment.application_id == norm_app_id)
            .order_by(Deployment.created_at.desc())
        ).all()
    )
    return DeploymentListResponse(application_id=norm_app_id, items=items, total=len(items))


@deployments_router.get(
    "/{deployment_id}",
    response_model=DeploymentResponse,
    summary="Get deployment details",
)
def get_deployment(
    deployment_id: str,
    db: Session = Depends(get_db),
) -> Deployment:
    """Retrieve runtime status and details for a single deployment."""
    try:
        norm_id = validate_uuid(deployment_id, "deployment_id")
    except DeploymentValidationError as exc:
        _raise_http(exc)

    deployment = db.get(Deployment, norm_id)
    if deployment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Deployment not found.",
        )
    return deployment


@deployments_router.post(
    "/{deployment_id}/stop",
    response_model=DeploymentResponse,
    summary="Stop a running deployment container",
)
def stop_deployment_route(
    deployment_id: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Deployment:
    """Stop a running deployment container and revoke its active routing."""
    try:
        return stop_deployment(deployment_id=deployment_id, db=db, settings=settings)
    except (
        DeploymentValidationError,
        DeploymentNotFoundError,
        DeploymentOperationError,
    ) as exc:
        _raise_http(exc)


@deployments_router.post(
    "/{deployment_id}/restart",
    response_model=DeploymentResponse,
    summary="Restart a deployment container",
)
def restart_deployment_route(
    deployment_id: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Deployment:
    """Restart a running or stopped deployment container."""
    try:
        return restart_deployment(deployment_id=deployment_id, db=db, settings=settings)
    except (
        DeploymentValidationError,
        DeploymentNotFoundError,
        DuplicateActiveDeploymentError,
        DeploymentOperationError,
    ) as exc:
        _raise_http(exc)


@deployments_router.delete(
    "/{deployment_id}",
    response_model=DeleteDeploymentResponse,
    summary="Remove a deployment container and delete its record",
)
def delete_deployment_route(
    deployment_id: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> DeleteDeploymentResponse:
    """Force-remove the associated container and delete the deployment record."""
    try:
        norm_id = validate_uuid(deployment_id, "deployment_id")
        delete_deployment(deployment_id=norm_id, db=db, settings=settings)
        return DeleteDeploymentResponse(deleted=True, deployment_id=norm_id)
    except (
        DeploymentValidationError,
        DeploymentNotFoundError,
        DeploymentOperationError,
    ) as exc:
        _raise_http(exc)
