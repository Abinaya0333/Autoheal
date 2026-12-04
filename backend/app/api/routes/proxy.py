import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.models.deployment import Deployment, DeploymentStatus
from app.services.deployment_service import DeploymentValidationError, validate_uuid

proxy_router = APIRouter(prefix="/apps", tags=["application-access"])

_HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
}


@proxy_router.api_route(
    "/{deployment_id}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    include_in_schema=False,
)
@proxy_router.api_route(
    "/{deployment_id}/{subpath:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    summary="Secure reverse-proxy gateway for running deployed applications",
)
async def proxy_application_request(
    deployment_id: str,
    request: Request,
    subpath: str = "",
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    """Validate deployment state and port bounds before forwarding HTTP traffic."""
    try:
        norm_id = validate_uuid(deployment_id, "deployment_id")
    except DeploymentValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    deployment = db.get(Deployment, norm_id)
    if deployment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Deployment not found.",
        )

    if deployment.deployment_status != DeploymentStatus.RUNNING.value:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Deployment is not currently running.",
        )

    port = deployment.assigned_port
    if (
        port is None
        or port < settings.deploy_port_min
        or port > settings.deploy_port_max
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Deployment port is outside the permitted application range.",
        )

    clean_subpath = subpath.lstrip("/")
    target_url = f"http://127.0.0.1:{port}/{clean_subpath}"
    if request.url.query:
        target_url = f"{target_url}?{request.url.query}"

    forward_headers = {
        k: v
        for k, v in request.headers.items()
        if k.lower() not in _HOP_BY_HOP_HEADERS
    }
    body = await request.body()

    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=15.0) as client:
            upstream = await client.request(
                method=request.method,
                url=target_url,
                headers=forward_headers,
                content=body,
            )
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Deployed application container is unreachable.",
        ) from exc

    response_headers = {
        k: v
        for k, v in upstream.headers.items()
        if k.lower() not in _HOP_BY_HOP_HEADERS
    }

    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        headers=response_headers,
        media_type=upstream.headers.get("content-type"),
    )
