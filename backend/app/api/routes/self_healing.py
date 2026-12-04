from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.monitoring_security import (
    require_monitoring_auth,
    resolve_application_scope,
    verify_deployment_ownership,
)
from app.models.application import Application
from app.models.deployment import Deployment
from app.models.self_healing import (
    RecoveryEvent,
    RecoveryEventStatus,
    RecoveryPolicy,
    RecoveryTriggerMode,
)
from app.schemas.self_healing import (
    ManualRecoveryRequest,
    RecoveryEventListResponse,
    RecoveryEventResponse,
    RecoveryPolicyListResponse,
    RecoveryPolicyResponse,
    RecoveryPolicyUpdateRequest,
)
from app.services.deployment_service import DeploymentValidationError, validate_uuid
from app.services.self_healing_service import (
    RecoveryBlockedError,
    RecoveryConcurrencyError,
    SelfHealingNotFoundError,
    SelfHealingValidationError,
    execute_recovery,
    get_or_create_policy,
    validate_permitted_actions,
)

self_healing_router = APIRouter(
    prefix="/self-healing",
    tags=["self-healing"],
    dependencies=[Depends(require_monitoring_auth)],
)


def _serialize_policy(
    policy: RecoveryPolicy,
    deployment: Deployment,
    app_names: dict[str, str],
) -> RecoveryPolicyResponse:
    return RecoveryPolicyResponse(
        id=policy.id,
        deployment_id=policy.deployment_id,
        application_id=deployment.application_id,
        application_name=app_names.get(deployment.application_id, deployment.application_id),
        deployment_status=deployment.deployment_status,
        enabled=policy.enabled,
        auto_recovery_enabled=policy.auto_recovery_enabled,
        permitted_actions=policy.permitted_actions_list,
        max_retries=policy.max_retries,
        retry_count=policy.retry_count,
        cooldown_seconds=policy.cooldown_seconds,
        verification_timeout_seconds=policy.verification_timeout_seconds,
        last_recovery_at=policy.last_recovery_at,
        created_at=policy.created_at,
        updated_at=policy.updated_at,
    )


def _serialize_event(
    event: RecoveryEvent,
    deployments_map: dict[str, Deployment],
    app_names: dict[str, str],
) -> RecoveryEventResponse:
    dep = deployments_map.get(event.deployment_id) or event.deployment
    app_id = dep.application_id if dep else None
    return RecoveryEventResponse(
        id=event.id,
        deployment_id=event.deployment_id,
        application_id=app_id,
        application_name=app_names.get(app_id, app_id) if app_id else None,
        container_name=dep.container_name if dep else None,
        alert_id=event.alert_id,
        recovery_action=event.recovery_action,
        status=event.status,
        trigger_mode=event.trigger_mode,
        failure_reason=event.failure_reason,
        attempt_number=event.attempt_number,
        started_at=event.started_at,
        completed_at=event.completed_at,
        verification_result=event.verification_result,
        error_message=event.error_message,
        created_at=event.created_at,
    )


def _load_owned_deployment(
    deployment_id: str,
    db: Session,
    application_scope: Optional[str],
) -> Deployment:
    try:
        norm_id = validate_uuid(deployment_id, "deployment_id")
    except DeploymentValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    deployment = db.get(Deployment, norm_id)
    if deployment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment not found.")

    verify_deployment_ownership(deployment, application_scope)
    return deployment


@self_healing_router.get(
    "/policies",
    response_model=RecoveryPolicyListResponse,
    summary="List recovery policies across deployments",
)
def list_recovery_policies(
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RecoveryPolicyListResponse:
    query = select(Deployment).order_by(Deployment.created_at.desc())
    if application_scope:
        try:
            norm_app_id = validate_uuid(application_scope, "application_id")
        except DeploymentValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        query = query.where(Deployment.application_id == norm_app_id)

    deployments = list(db.scalars(query).all())
    app_names = {app.id: app.application_name for app in db.scalars(select(Application)).all()}
    items = [
        _serialize_policy(
            get_or_create_policy(db, deployment_id=dep.deployment_id, settings=settings),
            dep,
            app_names,
        )
        for dep in deployments
    ]
    return RecoveryPolicyListResponse(items=items, total=len(items))


@self_healing_router.get(
    "/policies/{deployment_id}",
    response_model=RecoveryPolicyResponse,
    summary="Get recovery policy for a deployment",
)
def get_recovery_policy(
    deployment_id: str,
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RecoveryPolicyResponse:
    dep = _load_owned_deployment(deployment_id, db, application_scope)
    policy = get_or_create_policy(db, deployment_id=dep.deployment_id, settings=settings)
    app_names = {app.id: app.application_name for app in db.scalars(select(Application)).all()}
    return _serialize_policy(policy, dep, app_names)


@self_healing_router.put(
    "/policies/{deployment_id}",
    response_model=RecoveryPolicyResponse,
    summary="Update recovery policy settings for a deployment",
)
def update_recovery_policy(
    deployment_id: str,
    payload: RecoveryPolicyUpdateRequest,
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RecoveryPolicyResponse:
    dep = _load_owned_deployment(deployment_id, db, application_scope)
    policy = get_or_create_policy(db, deployment_id=dep.deployment_id, settings=settings)

    if payload.permitted_actions is not None:
        try:
            policy.permitted_actions = validate_permitted_actions(payload.permitted_actions)
        except SelfHealingValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if payload.enabled is not None:
        policy.enabled = payload.enabled
    if payload.auto_recovery_enabled is not None:
        policy.auto_recovery_enabled = payload.auto_recovery_enabled
    if payload.max_retries is not None:
        policy.max_retries = payload.max_retries
    if payload.cooldown_seconds is not None:
        policy.cooldown_seconds = payload.cooldown_seconds
    if payload.verification_timeout_seconds is not None:
        policy.verification_timeout_seconds = payload.verification_timeout_seconds
    if payload.reset_retry_count:
        policy.retry_count = 0
        policy.last_recovery_at = None

    db.commit()
    db.refresh(policy)
    app_names = {app.id: app.application_name for app in db.scalars(select(Application)).all()}
    return _serialize_policy(policy, dep, app_names)


@self_healing_router.get(
    "/events",
    response_model=RecoveryEventListResponse,
    summary="List recovery execution history and overview counts",
)
def list_recovery_events(
    deployment_id: Optional[str] = Query(default=None),
    event_status: Optional[str] = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=200),
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
) -> RecoveryEventListResponse:
    stmt = select(RecoveryEvent).order_by(RecoveryEvent.created_at.desc())

    if deployment_id:
        dep = _load_owned_deployment(deployment_id, db, application_scope)
        stmt = stmt.where(RecoveryEvent.deployment_id == dep.deployment_id)
    elif application_scope:
        try:
            norm_app_id = validate_uuid(application_scope, "application_id")
        except DeploymentValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        scoped_dep_ids = list(
            db.scalars(
                select(Deployment.deployment_id).where(Deployment.application_id == norm_app_id)
            ).all()
        )
        if not scoped_dep_ids:
            return RecoveryEventListResponse(
                items=[],
                total=0,
                summary={
                    "total_attempts": 0,
                    "recovered": 0,
                    "failed": 0,
                    "blocked": 0,
                    "recovering_deployments": 0,
                },
            )
        stmt = stmt.where(RecoveryEvent.deployment_id.in_(scoped_dep_ids))

    if event_status:
        stmt = stmt.where(RecoveryEvent.status == event_status.strip().upper())

    all_matching = list(db.scalars(stmt).all())
    deployments_map = {
        d.deployment_id: d for d in db.scalars(select(Deployment)).all()
    }
    app_names = {app.id: app.application_name for app in db.scalars(select(Application)).all()}

    active_dep_ids = {
        e.deployment_id
        for e in all_matching
        if e.status in (RecoveryEventStatus.PENDING.value, RecoveryEventStatus.RUNNING.value)
    }
    summary = {
        "total_attempts": len(all_matching),
        "recovered": sum(1 for e in all_matching if e.status == RecoveryEventStatus.RECOVERED.value),
        "failed": sum(1 for e in all_matching if e.status == RecoveryEventStatus.FAILED.value),
        "blocked": sum(1 for e in all_matching if e.status == RecoveryEventStatus.BLOCKED.value),
        "recovering_deployments": len(active_dep_ids),
    }

    sliced = all_matching[:limit]
    items = [_serialize_event(ev, deployments_map, app_names) for ev in sliced]
    return RecoveryEventListResponse(items=items, total=len(all_matching), summary=summary)


@self_healing_router.get(
    "/events/{event_id}",
    response_model=RecoveryEventResponse,
    summary="Get recovery event details by ID",
)
def get_recovery_event(
    event_id: str,
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
) -> RecoveryEventResponse:
    try:
        norm_event_id = validate_uuid(event_id, "event_id")
    except DeploymentValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    event = db.get(RecoveryEvent, norm_event_id)
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recovery event not found.")

    dep = db.get(Deployment, event.deployment_id)
    if dep is not None:
        verify_deployment_ownership(dep, application_scope)

    deployments_map = {dep.deployment_id: dep} if dep else {}
    app_names = {app.id: app.application_name for app in db.scalars(select(Application)).all()}
    return _serialize_event(event, deployments_map, app_names)


@self_healing_router.post(
    "/deployments/{deployment_id}/recover",
    response_model=RecoveryEventResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Manually trigger a controlled recovery operation for a deployment",
)
def trigger_manual_recovery(
    deployment_id: str,
    payload: Optional[ManualRecoveryRequest] = Body(default=None),
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RecoveryEventResponse:
    dep = _load_owned_deployment(deployment_id, db, application_scope)

    req = payload or ManualRecoveryRequest()
    reason = (req.reason or "").strip() or "Operator-initiated manual recovery."

    try:
        event = execute_recovery(
            db,
            deployment_id=dep.deployment_id,
            action=req.action,
            trigger_mode=RecoveryTriggerMode.MANUAL.value,
            failure_reason=reason,
            settings=settings,
        )
    except SelfHealingValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except SelfHealingNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except (RecoveryConcurrencyError, RecoveryBlockedError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    deployments_map = {dep.deployment_id: dep}
    app_names = {app.id: app.application_name for app in db.scalars(select(Application)).all()}
    return _serialize_event(event, deployments_map, app_names)
