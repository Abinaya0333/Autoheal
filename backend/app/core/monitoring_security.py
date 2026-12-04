import secrets
import threading
import time
from collections import defaultdict, deque
from typing import Optional

from fastapi import Depends, Header, HTTPException, Query, Request, WebSocket, status

from app.core.config import Settings, get_settings
from app.models.deployment import Deployment
from app.services.deployment_service import DeploymentValidationError, validate_uuid


class MonitoringRateLimiter:
    """Thread-safe sliding-window rate limiter for monitoring endpoints."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._requests: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, limit_per_minute: int) -> None:
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            bucket = self._requests[key]
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= limit_per_minute:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Monitoring rate limit exceeded. Try again shortly.",
                )
            bucket.append(now)

    def reset(self) -> None:
        with self._lock:
            self._requests.clear()


rate_limiter = MonitoringRateLimiter()


def _extract_bearer(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return None


def verify_token_value(provided: Optional[str], settings: Settings) -> bool:
    expected = (settings.monitoring_api_token or "").strip()
    if not expected or not provided:
        return False
    return secrets.compare_digest(provided, expected)


def require_monitoring_auth(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    x_monitoring_token: Optional[str] = Header(default=None, alias="X-Monitoring-Token"),
    settings: Settings = Depends(get_settings),
) -> None:
    """Authenticate REST monitoring requests and enforce per-client rate limits."""
    provided = x_monitoring_token or _extract_bearer(authorization)
    if not verify_token_value(provided, settings):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized: valid monitoring token required.",
        )

    client_host = request.client.host if request.client else "unknown"
    rate_limiter.check(f"rest:{client_host}", settings.monitoring_rate_limit_per_minute)


def extract_websocket_token(
    websocket: WebSocket,
    token: Optional[str] = None,
) -> Optional[str]:
    if token:
        return token.strip()
    header_token = websocket.headers.get("x-monitoring-token")
    if header_token:
        return header_token.strip()
    return _extract_bearer(websocket.headers.get("authorization"))


def verify_deployment_ownership(
    deployment: Deployment,
    application_id: Optional[str],
) -> None:
    """Prevent cross-application access when an application scope is provided."""
    if not application_id:
        return
    try:
        norm_app_id = validate_uuid(application_id, "application_id")
    except DeploymentValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    if deployment.application_id != norm_app_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Deployment does not belong to the specified application.",
        )


def resolve_application_scope(
    application_id: Optional[str] = Query(default=None),
    x_application_id: Optional[str] = Header(default=None, alias="X-Application-Id"),
) -> Optional[str]:
    return application_id or x_application_id
