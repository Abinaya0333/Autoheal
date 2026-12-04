import asyncio
import logging
from collections import defaultdict
from typing import Any, Callable

from fastapi import WebSocket
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models.deployment import Deployment
from app.services.monitoring_service import record_monitoring_sample
from app.services.self_healing_service import (
    evaluate_and_trigger_auto_recovery,
    is_recovery_in_progress,
)

logger = logging.getLogger(__name__)


def serialize_monitoring_payload(
    *,
    deployment: Deployment,
    metric,
    health_check,
    active_alerts: list,
) -> dict[str, Any]:
    return {
        "type": "telemetry",
        "deployment_id": deployment.deployment_id,
        "application_id": deployment.application_id,
        "deployment_status": deployment.deployment_status,
        "metric": {
            "metric_id": metric.metric_id,
            "cpu_percent": metric.cpu_percent,
            "memory_usage_bytes": metric.memory_usage_bytes,
            "memory_limit_bytes": metric.memory_limit_bytes,
            "memory_percent": metric.memory_percent,
            "network_rx_bytes": metric.network_rx_bytes,
            "network_tx_bytes": metric.network_tx_bytes,
            "uptime_seconds": metric.uptime_seconds,
            "restart_count": metric.restart_count,
            "container_status": metric.container_status,
            "exit_code": metric.exit_code,
            "health_classification": metric.health_classification,
            "health_check_result": metric.health_check_result,
            "recorded_at": metric.recorded_at.isoformat(),
        },
        "health": {
            "check_id": health_check.check_id,
            "container_status": health_check.container_status,
            "docker_health_status": health_check.docker_health_status,
            "http_status_code": health_check.http_status_code,
            "http_response_ms": health_check.http_response_ms,
            "health_classification": health_check.health_classification,
            "health_check_result": health_check.health_check_result,
            "consecutive_failures": health_check.consecutive_failures,
            "details": health_check.details,
            "checked_at": health_check.checked_at.isoformat(),
        },
        "active_alerts": [
            {
                "alert_id": alert.alert_id,
                "deployment_id": alert.deployment_id,
                "alert_type": alert.alert_type,
                "severity": alert.severity,
                "description": alert.description,
                "acknowledged": alert.acknowledged,
                "resolved": alert.resolved,
                "created_at": alert.created_at.isoformat(),
            }
            for alert in active_alerts
        ],
    }


def _collect_and_serialize_sync(
    deployment_id: str,
    session_factory: Callable[[], Session],
    settings: Settings,
) -> dict[str, Any] | None:
    db = session_factory()
    try:
        deployment = db.get(Deployment, deployment_id)
        if deployment is None:
            return None
        metric, health_check, alerts = record_monitoring_sample(
            db,
            deployment=deployment,
            settings=settings,
        )
        return serialize_monitoring_payload(
            deployment=deployment,
            metric=metric,
            health_check=health_check,
            active_alerts=alerts,
        )
    finally:
        db.close()


def _run_auto_recovery_sync(
    deployment_id: str,
    session_factory: Callable[[], Session],
    settings: Settings,
) -> None:
    db = session_factory()
    try:
        evaluate_and_trigger_auto_recovery(
            db,
            deployment_id=deployment_id,
            settings=settings,
        )
    finally:
        db.close()


class MonitoringHub:
    """Shares one periodic Docker telemetry collector per subscribed deployment_id."""

    def __init__(self) -> None:
        self._subscribers: dict[str, set[WebSocket]] = defaultdict(set)
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._recovery_tasks: dict[str, asyncio.Task[None]] = {}
        self._lock = asyncio.Lock()

    def subscriber_count(self, deployment_id: str) -> int:
        return len(self._subscribers.get(deployment_id, ()))

    def active_task_count(self) -> int:
        return sum(1 for task in self._tasks.values() if not task.done())

    async def subscribe(
        self,
        *,
        deployment_id: str,
        websocket: WebSocket,
        session_factory: Callable[[], Session],
        settings: Settings,
    ) -> None:
        async with self._lock:
            self._subscribers[deployment_id].add(websocket)
            task = self._tasks.get(deployment_id)
            if task is None or task.done():
                self._tasks[deployment_id] = asyncio.create_task(
                    self._collector_loop(
                        deployment_id=deployment_id,
                        session_factory=session_factory,
                        settings=settings,
                    ),
                    name=f"monitoring-collector-{deployment_id[:8]}",
                )

    async def unsubscribe(self, deployment_id: str, websocket: WebSocket) -> None:
        task_to_cancel: asyncio.Task[None] | None = None
        async with self._lock:
            subs = self._subscribers.get(deployment_id)
            if subs is not None:
                subs.discard(websocket)
                if not subs:
                    self._subscribers.pop(deployment_id, None)
                    task_to_cancel = self._tasks.pop(deployment_id, None)

        if task_to_cancel is not None and not task_to_cancel.done():
            task_to_cancel.cancel()
            try:
                await task_to_cancel
            except asyncio.CancelledError:
                pass

    async def broadcast(self, deployment_id: str, payload: dict[str, Any]) -> None:
        async with self._lock:
            targets = list(self._subscribers.get(deployment_id, ()))

        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                stale.append(ws)

        for ws in stale:
            await self.unsubscribe(deployment_id, ws)

    async def _collector_loop(
        self,
        *,
        deployment_id: str,
        session_factory: Callable[[], Session],
        settings: Settings,
    ) -> None:
        try:
            while True:
                payload = await asyncio.to_thread(
                    _collect_and_serialize_sync,
                    deployment_id,
                    session_factory,
                    settings,
                )
                if payload is None:
                    await self.broadcast(
                        deployment_id,
                        {
                            "type": "error",
                            "deployment_id": deployment_id,
                            "message": "Deployment no longer exists.",
                        },
                    )
                    break

                await self.broadcast(deployment_id, payload)

                # Trigger Stage 5 failure evaluation & recovery asynchronously without blocking telemetry
                health_level = (payload.get("health") or {}).get("health_classification")
                if health_level in ("WARNING", "CRITICAL") and not is_recovery_in_progress(deployment_id):
                    existing_rec = self._recovery_tasks.get(deployment_id)
                    if existing_rec is None or existing_rec.done():
                        self._recovery_tasks[deployment_id] = asyncio.create_task(
                            self._run_recovery_task(
                                deployment_id=deployment_id,
                                session_factory=session_factory,
                                settings=settings,
                            ),
                            name=f"self-healing-{deployment_id[:8]}",
                        )

                await asyncio.sleep(settings.monitoring_interval_seconds)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("Collector loop error for deployment %s: %s", deployment_id, exc)
            await self.broadcast(
                deployment_id,
                {
                    "type": "error",
                    "deployment_id": deployment_id,
                    "message": "Telemetry collection encountered an unexpected error.",
                },
            )

    async def _run_recovery_task(
        self,
        *,
        deployment_id: str,
        session_factory: Callable[[], Session],
        settings: Settings,
    ) -> None:
        try:
            await asyncio.to_thread(
                _run_auto_recovery_sync,
                deployment_id,
                session_factory,
                settings,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("Background self-healing task error for %s: %s", deployment_id, exc)
        finally:
            self._recovery_tasks.pop(deployment_id, None)

    async def shutdown(self) -> None:
        async with self._lock:
            tasks = list(self._tasks.values()) + list(self._recovery_tasks.values())
            self._tasks.clear()
            self._recovery_tasks.clear()
            self._subscribers.clear()

        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


monitoring_hub = MonitoringHub()
