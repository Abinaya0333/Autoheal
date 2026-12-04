# AutoHealCloud API Documentation (Stage 2)

Base URL (local development): `http://127.0.0.1:8000`

Interactive OpenAPI docs (when the FastAPI server is running):
- Swagger UI: `http://127.0.0.1:8000/docs`
- ReDoc: `http://127.0.0.1:8000/redoc`

---

## Health Endpoints

### `GET /api/health`
Returns the health status of the AutoHealCloud backend service.

**Response (`200 OK`):**
```json
{
  "status": "healthy",
  "service": "auto-heal-cloud"
}
```

---

## Application Endpoints (Stage 1)

### `POST /api/applications/validate`
Validates a GitHub HTTPS repository URL, extracts owner/repository names, and verifies public accessibility (and optional branch existence) via non-interactive `git ls-remote`.

### `POST /api/applications/clone`
Generates a unique `application_id` (UUID) and shallow-clones a validated public GitHub repository into an isolated workspace directory (`WORKSPACE_ROOT/<application_id>`).

### `POST /api/applications`
Registers a successfully cloned repository in PostgreSQL with initial status `READY`. Prevents duplicate registrations for the same `(repository_url, branch_name)`.

### `GET /api/applications`
Lists all registered applications ordered newest first (`{"items": [...], "total": N}`).

### `GET /api/applications/{application_id}`
Retrieves metadata for a single registered application by ID.

---

## Build Engine Endpoints (Stage 2)

### `POST /api/applications/{application_id}/inspect`
Statically inspects a registered application's cloned workspace without executing code.

**Response (`200 OK`):**
```json
{
  "application_id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "supported": true,
  "detected_framework": "nodejs",
  "package_manager": "npm",
  "install_command": "npm ci --ignore-scripts --no-audit --no-fund",
  "build_command": "npm run build",
  "requires_build_step": true,
  "detected_files": ["package.json", "package-lock.json"],
  "metadata": {
    "name": "sample-app",
    "version": "1.0.0",
    "detected_stack": ["React", "Vite"],
    "dependency_count": 2,
    "script_names": ["build", "dev"],
    "has_dockerfile": false
  },
  "warnings": [],
  "errors": []
}
```

**Error Responses:**
- `400 Bad Request`: Invalid `application_id` UUID format or missing cloned workspace.
- `404 Not Found`: Application is not registered.

---

### `POST /api/applications/{application_id}/build`
Creates a `builds` record in PostgreSQL (`PENDING -> INSPECTING -> BUILDING -> SUCCESS | FAILED`), inspects the workspace, and executes the build inside an isolated temporary Docker container.

**Response (`201 Created`):**
```json
{
  "build_id": "8e3b2e91-1f54-4a2b-a860-5c17d9a77e11",
  "application_id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "detected_framework": "nodejs",
  "package_manager": "npm",
  "build_status": "SUCCESS",
  "build_started_at": "2026-12-04T10:15:00Z",
  "build_completed_at": "2026-12-04T10:15:18Z",
  "build_error_summary": null,
  "created_at": "2026-12-04T10:15:00Z"
}
```

When a project is unsupported or a container build fails (including if Docker Desktop is unavailable), `build_status` is persisted as `FAILED` with a sanitized diagnostic in `build_error_summary`.

---

### `GET /api/applications/{application_id}/builds`
Lists all build records associated with `application_id` ordered newest first.

**Response (`200 OK`):**
```json
{
  "application_id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "items": [],
  "total": 0
}
```

---

### `GET /api/builds/{build_id}`
Retrieves a single build record by `build_id`. Returns `400 Bad Request` for malformed UUIDs and `404 Not Found` if not found.

---

## Error Response Format

All HTTP, validation, database, and unexpected server errors return structured JSON without exposing internal stack traces, secrets, or filesystem paths:

```json
{
  "error": {
    "type": "http_error",
    "status_code": 404,
    "message": "Application not found."
  }
}
```
