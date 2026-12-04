# AutoHealCloud API Documentation (Stage 4)

Base URL (local development): `http://127.0.0.1:8000`

Interactive OpenAPI docs:
- Swagger UI: `http://127.0.0.1:8000/docs`
- ReDoc: `http://127.0.0.1:8000/redoc`

---

## Health, Application, Build & Deployment Endpoints (Stages 0–3)

- `GET /api/health` — Service health check.
- `POST /api/applications/validate`, `POST /api/applications/clone`, `POST /api/applications`, `GET /api/applications`, `GET /api/applications/{application_id}` — GitHub repo validation, cloning, and registration.
- `POST /api/applications/{application_id}/inspect`, `POST /api/applications/{application_id}/build`, `GET /api/applications/{application_id}/builds`, `GET /api/builds/{build_id}` — Static inspection and isolated Docker builds.
- `POST /api/applications/{application_id}/deploy`, `GET /api/applications/{application_id}/deployments`, `GET /api/deployments/{deployment_id}`, `POST /api/deployments/{deployment_id}/stop`, `POST /api/deployments/{deployment_id}/restart`, `DELETE /api/deployments/{deployment_id}` — Container deployment and runtime lifecycle management.
- `ANY /apps/{deployment_id}/{subpath}` — Validated reverse-proxy gateway for `RUNNING` containers.

---

## Monitoring, Health & Alert Endpoints (Stage 4)

> **Authentication:** All Stage 4 monitoring endpoints require `MONITORING_API_TOKEN` passed via `X-Monitoring-Token: <token>`, `Authorization: Bearer <token>`, or `?token=<token>` (WebSocket). Missing or invalid tokens return `401 Unauthorized` (or WebSocket close code `4001`).
> **Ownership & Rate Limiting:** Passing `application_id` (query or `X-Application-Id`) validates deployment ownership (`403` / WS `4003` on mismatch). Requests exceeding `MONITORING_RATE_LIMIT_PER_MINUTE` return `429` (or WS `4029`).

### `GET /api/deployments/{deployment_id}/metrics?limit=100`
Returns bounded chronological metric history (`1 <= limit <= 500`) including `cpu_percent`, `memory_usage_bytes`, `memory_limit_bytes`, `memory_percent`, `network_rx_bytes`, `network_tx_bytes`, `uptime_seconds`, `restart_count`, `container_status`, `exit_code`, `health_classification`, `health_check_result`, and `recorded_at`.

### `GET /api/deployments/{deployment_id}/health`
Collects a fresh live Docker + HTTP health sample, evaluates health thresholds & consecutive failure counts, synchronizes alerts, enforces retention pruning, and returns the `HealthCheckResponse`.

### `GET /api/monitoring/overview?refresh=true`
Returns fleet summary (`total_deployed_applications`, `healthy_containers`, `warning_containers`, `critical_containers`, `unavailable_containers`, `active_alerts_count`) and per-deployment latest telemetry (`items`).

### `GET /api/monitoring/alerts?deployment_id=...&resolved=false&limit=100`
Lists alert records filtered optionally by `deployment_id`, `application_id`, and `resolved` state.

### `POST /api/monitoring/alerts/{alert_id}/acknowledge`
Marks an alert as acknowledged (`acknowledged: true`, `acknowledged_at`).

### `WS /api/monitoring/ws/{deployment_id}?token=<token>&application_id=<uuid>`
Authenticated WebSocket stream broadcasting live `telemetry` frames (`metric`, `health`, and `active_alerts`) every `MONITORING_INTERVAL_SECONDS` from a shared per-deployment collector task. Supports `"ping"` text frames (`{"type": "pong"}`).
