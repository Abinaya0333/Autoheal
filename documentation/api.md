# AutoHealCloud API Documentation (Stage 1)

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

## Application Endpoints

### `POST /api/applications/validate`
Validates a GitHub HTTPS repository URL, extracts owner/repository names, and verifies public accessibility (and optional branch existence) via non-interactive `git ls-remote`.

**Request Body:**
```json
{
  "repository_url": "https://github.com/octocat/Hello-World",
  "branch_name": null
}
```

**Success Response (`200 OK`):**
```json
{
  "valid": true,
  "accessible": true,
  "repository_url": "https://github.com/octocat/Hello-World",
  "repository_owner": "octocat",
  "repository_name": "Hello-World",
  "default_branch": "master",
  "requested_branch": null,
  "branch_valid": true,
  "message": "Public GitHub repository is valid and accessible."
}
```

**Error Responses:**
- `400 Bad Request`: Invalid URL scheme/format, non-GitHub host, embedded credentials, or invalid branch name format.
- `404 Not Found`: Repository does not exist, is private/inaccessible, or requested branch was not found.
- `502 Bad Gateway`: Network or timeout error connecting to GitHub.

---

### `POST /api/applications/clone`
Generates a unique `application_id` (UUID) and shallow-clones a validated public GitHub repository into an isolated workspace directory (`WORKSPACE_ROOT/<application_id>`). Never exposes internal filesystem paths and never executes repository code.

**Request Body:**
```json
{
  "repository_url": "https://github.com/octocat/Hello-World",
  "branch_name": "master"
}
```

**Success Response (`200 OK`):**
```json
{
  "application_id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "application_name": "Hello-World",
  "repository_url": "https://github.com/octocat/Hello-World",
  "repository_owner": "octocat",
  "repository_name": "Hello-World",
  "branch_name": "master",
  "cloned": true,
  "message": "Repository cloned into an isolated workspace."
}
```

---

### `POST /api/applications`
Registers a successfully cloned repository in PostgreSQL with initial status `READY`. Prevents duplicate registrations for the same `(repository_url, branch_name)`.

**Request Body:**
```json
{
  "application_id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "application_name": "Hello-World",
  "repository_url": "https://github.com/octocat/Hello-World",
  "branch_name": "master"
}
```

**Success Response (`201 Created`):**
```json
{
  "id": "2c8d3f0a-7c5c-4c36-9f6b-1e2f90d4a112",
  "application_name": "Hello-World",
  "repository_url": "https://github.com/octocat/Hello-World",
  "repository_name": "Hello-World",
  "repository_owner": "octocat",
  "branch_name": "master",
  "status": "READY",
  "created_at": "2026-12-04T10:00:00Z",
  "updated_at": "2026-12-04T10:00:00Z"
}
```

**Error Responses:**
- `400 Bad Request`: Cloned workspace does not exist for `application_id`, or invalid URL/branch.
- `409 Conflict`: Duplicate registration for the same repository URL and branch.
- `503 Service Unavailable`: Database not configured or unreachable.

---

### `GET /api/applications`
Lists all registered applications ordered newest first.

**Success Response (`200 OK`):**
```json
{
  "items": [],
  "total": 0
}
```

---

### `GET /api/applications/{application_id}`
Retrieves metadata for a single registered application by ID. Returns `404 Not Found` if not registered.

---

## Error Response Format

All HTTP, validation, database, and unexpected server errors return structured JSON without exposing internal stack traces or filesystem paths:

```json
{
  "error": {
    "type": "http_error",
    "status_code": 404,
    "message": "Repository was not found or is private/inaccessible."
  }
}
```
