import asyncio
from typing import Optional

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db, get_session_factory
from app.core.monitoring_security import (
    extract_websocket_token,
    rate_limiter,
    require_monitoring_auth,
    resolve_application_scope,
    verify_deployment_ownership,
    verify_token_value,
)
from app.models.application import Application
from app.models.deployment import Deployment, DeploymentStatus
from app.models.monitoring import Alert, HealthCheck, HealthClassification, MonitoringMetric
from app.schemas.monitoring import (
    AlertListResponse,
    AlertResponse,
    DeploymentOverviewItem,
    HealthCheckResponse,
    MonitoringMetricsHistoryResponse,
    MonitoringOverviewResponse,
)
from app.services.alert_service import acknowledge_alert
from app.services.deployment_service import DeploymentValidationError, validate_uuid
from app.services.monitoring_hub import monitoring_hub
from app.services.monitoring_service import record_monitoring_sample

monitoring_router = APIRouter(tags=["monitoring"])


def _get_deployment_checked(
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
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Deployment not found.",
        )

    verify_deployment_ownership(deployment, application_scope)
    return deployment


@monitoring_router.get(
    "/deployments/{deployment_id}/metrics",
    response_model=MonitoringMetricsHistoryResponse,
    dependencies=[Depends(require_monitoring_auth)],
    summary="Retrieve bounded historical metrics for a deployment",
)
def get_deployment_metrics(
    deployment_id: str,
    limit: int = Query(default=100, ge=1, le=500),
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
) -> MonitoringMetricsHistoryResponse:
    """Return recent persisted metrics ordered chronologically for charting."""
    deployment = _get_deployment_checked(deployment_id, db, application_scope)
    rows = list(
        db.scalars(
            select(MonitoringMetric)
            .where(MonitoringMetric.deployment_id == deployment.deployment_id)
            .order_by(MonitoringMetric.recorded_at.desc())
            .limit(limit)
        ).all()
    )
    rows.reverse()
    return MonitoringMetricsHistoryResponse(
        deployment_id=deployment.deployment_id,
        application_id=deployment.application_id,
        items=rows,
        total=len(rows),
    )


@monitoring_router.get(
    "/deployments/{deployment_id}/health",
    response_model=HealthCheckResponse,
    dependencies=[Depends(require_monitoring_auth)],
    summary="Run a live health check and return latest health classification",
)
def get_deployment_health(
    deployment_id: str,
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> HealthCheck:
    """Collect a fresh Docker + HTTP health sample, evaluate thresholds, and persist."""
    deployment = _get_deployment_checked(deployment_id, db, application_scope)
    _, health_check, _ = record_monitoring_sample(
        db,
        deployment=deployment,
        settings=settings,
    )
    return health_check


@monitoring_router.get(
    "/monitoring/overview",
    response_model=MonitoringOverviewResponse,
    dependencies=[Depends(require_monitoring_auth)],
    summary="Get aggregated monitoring overview across deployed applications",
)
def get_monitoring_overview(
    application_scope: Optional[str] = Depends(resolve_application_scope),
    refresh: bool = Query(default=True),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> MonitoringOverviewResponse:
    """Summarize deployment health counts and latest telemetry for the monitoring dashboard."""
    query = select(Deployment).order_by(Deployment.created_at.desc())
    if application_scope:
        try:
            norm_app_id = validate_uuid(application_scope, "application_id")
        except DeploymentValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        query = query.where(Deployment.application_id == norm_app_id)

    deployments = list(db.scalars(query).all())
    app_names = {
        app.id: app.application_name
        for app in db.scalars(select(Application)).all()
    }

    healthy_count = 0
    warning_count = 0
    critical_count = 0
    unavailable_count = 0
    overview_items: list[DeploymentOverviewItem] = []

    for dep in deployments:
        if refresh and dep.deployment_status in (
            DeploymentStatus.RUNNING.value,
            DeploymentStatus.STOPPED.value,
        ):
            latest_metric, _, active_alerts = record_monitoring_sample(
                db,
                deployment=dep,
                settings=settings,
            )
            active_alert_count = len(active_alerts)
        else:
            latest_metric = db.scalar(
                select(MonitoringMetric)
                .where(MonitoringMetric.deployment_id == dep.deployment_id)
                .order_by(MonitoringMetric.recorded_at.desc())
            )
            active_alert_count = (
                db.scalar(
                    select(func.count())
                    .select_from(Alert)
                    .where(
                        Alert.deployment_id == dep.deployment_id,
                        Alert.resolved.is_(False),
                    )
                )
                or 0
            )

        classification = (
            latest_metric.health_classification
            if latest_metric
            else HealthClassification.UNKNOWN.value
        )
        container_status = (
            latest_metric.container_status
            if latest_metric
            else dep.deployment_status.lower()
        )

        if classification == HealthClassification.HEALTHY.value:
            healthy_count += 1
        elif classification == HealthClassification.WARNING.value:
            warning_count += 1
        elif classification == HealthClassification.CRITICAL.value:
            critical_count += 1
        else:
            unavailable_count += 1

        if (
            classification == HealthClassification.CRITICAL.value
            and container_status in ("exited", "dead", "missing", "stopped")
        ):
            unavailable_count += 1

        overview_items.append(
            DeploymentOverviewItem(
                deployment_id=dep.deployment_id,
                application_id=dep.application_id,
                application_name=app_names.get(dep.application_id, dep.application_id),
                deployment_status=dep.deployment_status,
                container_name=dep.container_name,
                assigned_port=dep.assigned_port,
                health_classification=classification,
                container_status=container_status,
                cpu_percent=latest_metric.cpu_percent if latest_metric else 0.0,
                memory_percent=latest_metric.memory_percent if latest_metric else 0.0,
                uptime_seconds=latest_metric.uptime_seconds if latest_metric else 0,
                restart_count=latest_metric.restart_count if latest_metric else 0,
                active_alerts=active_alert_count,
                last_checked_at=latest_metric.recorded_at if latest_metric else None,
            )
        )

    total_active_alerts = (
        db.scalar(
            select(func.count()).select_from(Alert).where(Alert.resolved.is_(False))
        )
        or 0
    )

    return MonitoringOverviewResponse(
        total_deployed_applications=len(deployments),
        healthy_containers=healthy_count,
        warning_containers=warning_count,
        critical_containers=critical_count,
        unavailable_containers=unavailable_count,
        active_alerts_count=total_active_alerts,
        items=overview_items,
    )


@monitoring_router.get(
    "/monitoring/alerts",
    response_model=AlertListResponse,
    dependencies=[Depends(require_monitoring_auth)],
    summary="List monitoring alerts with optional deployment and resolution filters",
)
def list_monitoring_alerts(
    deployment_id: Optional[str] = Query(default=None),
    resolved: Optional[bool] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
) -> AlertListResponse:
    stmt = select(Alert).order_by(Alert.created_at.desc()).limit(limit)

    if deployment_id:
        dep = _get_deployment_checked(deployment_id, db, application_scope)
        stmt = stmt.where(Alert.deployment_id == dep.deployment_id)
    elif application_scope:
        try:
            norm_app_id = validate_uuid(application_scope, "application_id")
        except DeploymentValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        stmt = stmt.where(Alert.application_id == norm_app_id)

    if resolved is not None:
        stmt = stmt.where(Alert.resolved.is_(resolved))

    items = list(db.scalars(stmt).all())
    return AlertListResponse(items=items, total=len(items))


@monitoring_router.post(
    "/monitoring/alerts/{alert_id}/acknowledge",
    response_model=AlertResponse,
    dependencies=[Depends(require_monitoring_auth)],
    summary="Acknowledge an alert record",
)
def acknowledge_monitoring_alert(
    alert_id: str,
    application_scope: Optional[str] = Depends(resolve_application_scope),
    db: Session = Depends(get_db),
) -> Alert:
    try:
        norm_id = validate_uuid(alert_id, "alert_id")
    except DeploymentValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    alert = db.get(Alert, norm_id)
    if alert is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alert not found.")

    if application_scope:
        try:
            norm_app_id = validate_uuid(application_scope, "application_id")
        except DeploymentValidationError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        if alert.application_id != norm_app_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Alert does not belong to the specified application.",
            )

    return acknowledge_alert(db, alert=alert)


@monitoring_router.websocket("/monitoring/ws/{deployment_id}")
async def monitoring_websocket(
    websocket: WebSocket,
    deployment_id: str,
    token: Optional[str] = Query(default=None),
    application_id: Optional[str] = Query(default=None),
) -> None:
    """Stream real-time telemetry for a validated, authorized deployment."""
    settings: Settings = get_settings()
    override_settings = websocket.app.dependency_overrides.get(get_settings)
    if override_settings is not None:
        settings = override_settings()

    provided_token = extract_websocket_token(websocket, token)
    if not verify_token_value(provided_token, settings):
        await websocket.close(code=4001, reason="Unauthorized monitoring connection")
        return

    client_host = websocket.client.host if websocket.client else "unknown"
    try:
        rate_limiter.check(f"ws:{client_host}", settings.monitoring_rate_limit_per_minute)
    except HTTPException:
        await websocket.close(code=4029, reason="Monitoring rate limit exceeded")
        return

    try:
        norm_dep_id = validate_uuid(deployment_id, "deployment_id")
    except DeploymentValidationError:
        await websocket.close(code=4000, reason="Invalid deployment_id format")
        return

    session_factory = getattr(
        websocket.app.state,
        "monitoring_session_factory",
        None,
    ) or get_session_factory()

    db = session_factory()
    try:
        deployment = db.get(Deployment, norm_dep_id)
        if deployment is None:
            await websocket.close(code=4004, reason="Deployment not found")
            return
        if application_id:
            try:
                norm_app_id = validate_uuid(application_id, "application_id")
            except DeploymentValidationError:
                await websocket.close(code=4000, reason="Invalid application_id format")
                return
            if deployment.application_id != norm_app_id:
                await websocket.close(code=4003, reason="Deployment ownership check failed")
                return
    finally:
        db.close()

    await websocket.accept()
    await monitoring_hub.subscribe(
        deployment_id=norm_dep_id,
        websocket=websocket,
        session_factory=session_factory,
        settings=settings,
    )

    try:
        while True:
            # Keep socket alive and respond to client disconnect or lightweight ping frames
            message = await websocket.receive_text()
            if message.strip().lower() == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        pass
    except asyncio.CancelledError:
        pass
    finally:
        await monitoring_hub.unsubscribe(norm_dep_id, websocket)
