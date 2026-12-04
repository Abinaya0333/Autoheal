# AutoHealCloud API Documentation (Stage 5)

Base URL (local development): `http://127.0.0.1:8000`

Interactive OpenAPI docs:
- Swagger UI: `http://127.0.0.1:8000/docs`
- ReDoc: `http://127.0.0.1:8000/redoc`

---

## Stages 0–4 Endpoints

- `GET /api/health` — Service health check.
- `POST /api/applications/validate`, `POST /api/applications/clone`, `POST /api/applications`, `GET /api/applications`, `GET /api/applications/{application_id}` — GitHub validation, cloning, and registration.
- `POST /api/applications/{application_id}/inspect`, `POST /api/applications/{application_id}/build`, `GET /api/applications/{application_id}/builds`, `GET /api/builds/{build_id}` — Static inspection and isolated Docker builds.
- `POST /api/applications/{application_id}/deploy`, `GET /api/applications/{application_id}/deployments`, `GET /api/deployments/{deployment_id}`, `POST /api/deployments/{deployment_id}/stop`, `POST /api/deployments/{deployment_id}/restart`, `DELETE /api/deployments/{deployment_id}` — Container deployment and runtime lifecycle management.
- `ANY /apps/{deployment_id}/{subpath}` — Validated reverse-proxy gateway for `RUNNING` containers.
- `GET /api/deployments/{deployment_id}/metrics`, `GET /api/deployments/{deployment_id}/health`, `GET /api/monitoring/overview`, `GET /api/monitoring/alerts`, `POST /api/monitoring/alerts/{alert_id}/acknowledge`, `WS /api/monitoring/ws/{deployment_id}` — Real-time monitoring, health checks, and alerts.

---

## Self-Healing Endpoints (Stage 5)

> **Authentication & Authorization:** All Stage 5 endpoints require `MONITORING_API_TOKEN` (`X-Monitoring-Token` or `Authorization: Bearer`), enforce per-client rate limits (`429`), and validate optional `application_id` ownership (`403` on mismatch).

### `GET /api/self-healing/policies`
Lists recovery policies across deployments (creating safe defaults if not yet initialized).

### `GET /api/self-healing/policies/{deployment_id}`
Retrieves (or initializes default) `RecoveryPolicyResponse` for `deployment_id`.

### `PUT /api/self-healing/policies/{deployment_id}`
Updates `enabled`, `auto_recovery_enabled`, `permitted_actions` (`RESTART_CONTAINER`, `VERIFY_HEALTH`), `max_retries` (`1–10`), `cooldown_seconds` (`10–3600`), `verification_timeout_seconds` (`2–120`), and optional `reset_retry_count: true`.

### `GET /api/self-healing/events?deployment_id=...&status=...&limit=100`
Lists recovery audit events (`PENDING`, `RUNNING`, `RECOVERED`, `FAILED`, `BLOCKED`) ordered newest first, plus summary counts (`total_attempts`, `recovered`, `failed`, `blocked`, `recovering_deployments`).

### `GET /api/self-healing/events/{event_id}`
Retrieves a single `RecoveryEventResponse` by `event_id`.

### `POST /api/self-healing/deployments/{deployment_id}/recover`
Manually triggers a controlled recovery action (`RESTART_CONTAINER` or `VERIFY_HEALTH`) with an optional `reason`.

**Request Body:**
```json
{
  "action": "RESTART_CONTAINER",
  "reason": "Operator requested restart after HTTP 502 spike."
}
```

**Responses:**
- `201 Created`: `RecoveryEventResponse` (`RECOVERED` or `FAILED`).
- `400 Bad Request`: Invalid UUID or unsupported action.
- `401 Unauthorized` / `403 Forbidden`: Missing/invalid monitoring token or ownership mismatch.
- `404 Not Found`: Deployment not found.
- `409 Conflict`: Recovery already in progress, policy disabled, cooldown active, or retry limit exhausted (`BLOCKED` audit record persisted).
