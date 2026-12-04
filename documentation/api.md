# AutoHealCloud API Documentation (Stage 3)

Base URL (local development): `http://127.0.0.1:8000`

Interactive OpenAPI docs:
- Swagger UI: `http://127.0.0.1:8000/docs`
- ReDoc: `http://127.0.0.1:8000/redoc`

---

## Health & Application Endpoints (Stages 0–2)

- `GET /api/health` — Returns `{"status": "healthy", "service": "auto-heal-cloud"}`.
- `POST /api/applications/validate` — Validates a public GitHub HTTPS URL and remote accessibility.
- `POST /api/applications/clone` — Shallow-clones a validated repository into an isolated UUID workspace.
- `POST /api/applications` — Registers a cloned application (`status: READY`).
- `GET /api/applications` & `GET /api/applications/{application_id}` — Lists or retrieves registered applications.
- `POST /api/applications/{application_id}/inspect` — Statically detects framework, package manager, build commands, and start entrypoints.
- `POST /api/applications/{application_id}/build` — Creates and executes an isolated Docker build record.
- `GET /api/applications/{application_id}/builds` & `GET /api/builds/{build_id}` — Lists build history or retrieves a build record.

---

## Deployment & Runtime Endpoints (Stage 3)

### `POST /api/applications/{application_id}/deploy`
Deploys a `SUCCESS` build into an isolated running Docker container.

**Request Body (optional):**
```json
{
  "build_id": "8e3b2e91-1f54-4a2b-a860-5c17d9a77e11"
}
```
If `build_id` is omitted, the latest build for `application_id` is used (must have `build_status == "SUCCESS"`).

**Response (`201 Created`):**
```json
{
  "deployment_id": "d4b7a21e-6c9f-4e1a-9b3e-0a1b2c3d4e5f",
  "application_id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "build_id": "8e3b2e91-1f54-4a2b-a860-5c17d9a77e11",
  "container_id": "a1b2c3d4e5f6...",
  "container_name": "autohealcloud-app-2c8d3f0a-d4b7a21e",
  "deployment_status": "RUNNING",
  "assigned_port": 18000,
  "application_url": "http://127.0.0.1:8000/apps/d4b7a21e-6c9f-4e1a-9b3e-0a1b2c3d4e5f/",
  "created_at": "2026-12-04T10:30:00Z",
  "started_at": "2026-12-04T10:30:04Z",
  "stopped_at": null,
  "deployment_error_summary": null
}
```

**Error Responses:**
- `400 Bad Request`: Invalid UUID, missing workspace, failed/incomplete build, or missing start command.
- `404 Not Found`: Application or build not found.
- `409 Conflict`: Active deployment (`PENDING`/`DEPLOYING`/`RUNNING`) already exists for the application.

---

### `GET /api/applications/{application_id}/deployments`
Lists all deployments for `application_id` ordered newest first.

---

### `GET /api/deployments/{deployment_id}`
Retrieves details for a single deployment record.

---

### `POST /api/deployments/{deployment_id}/stop`
Stops a `RUNNING` deployment container, sets `deployment_status = STOPPED`, records `stopped_at`, and revokes reverse-proxy access.

---

### `POST /api/deployments/{deployment_id}/restart`
Restarts a `RUNNING` or `STOPPED` deployment container and restores `RUNNING` status. Rejects restarting a `STOPPED` deployment with `409 Conflict` if another active deployment is already running for the application.

---

### `DELETE /api/deployments/{deployment_id}`
Force-removes the Docker container (if present), removes the Nginx route, and deletes the deployment record (`{"deleted": true, "deployment_id": "..."}`).

---

## Secure Application Access Gateway

### `ANY /apps/{deployment_id}/{subpath}`
Forwards HTTP traffic to a `RUNNING` deployment's `127.0.0.1:{assigned_port}` listener.
- Returns `400` for malformed `deployment_id`.
- Returns `404` for unknown `deployment_id`.
- Returns `503` when `deployment_status != "RUNNING"` (stopped/failed deployments are inaccessible).
- Returns `403` if `assigned_port` is outside `DEPLOY_PORT_MIN..DEPLOY_PORT_MAX`.
