# AutoHealCloud API Reference (Stages 0–8)

Base URL: `http://127.0.0.1:3000`

> **Authentication & Rate Limiting:** Monitoring, Self-Healing, Incident Intelligence, Rollback, and AI Auto-Fix endpoints enforce `MONITORING_API_TOKEN` (`X-Monitoring-Token` or `Authorization: Bearer <token>`) via timing-safe comparison when configured, plus per-IP sliding-window rate limiting (`429`).

---

## System Health

- `GET /api/health` — Returns `{ "status": "healthy", "service": "auto-heal-cloud", "version": "0.8.0" }`.

---

## Applications, Inspection & Builds (Stages 1–2)

- `POST /api/applications/validate` — Validates a public `https://github.com/<owner>/<repo>` URL and optional branch name (`400` on SSRF/HTTP/traversal inputs, `404` if missing on GitHub).
- `POST /api/applications/clone` — Inspects remote GitHub repository manifests and provisions an isolated UUID workspace.
- `POST /api/applications` — Registers a cloned workspace (`201`, or `409` on duplicate repository + branch).
- `GET /api/applications` & `GET /api/applications/{applicationId}` — Lists and fetches registered applications.
- `POST /api/applications/{applicationId}/inspect` — Statically parses `package.json`, lockfiles, `requirements.txt`, `pyproject.toml`, and generates a hardened non-root Dockerfile (`USER 1000:1000` with `/app` & `/app/node_modules` ownership prepared prior to `npm ci`).
- `POST /api/applications/{applicationId}/build` — Produces build status (`SUCCESS | FAILED`), `image_tag`, `image_digest`, `generated_dockerfile`, and structured `build_logs`.
- `POST /api/applications/{applicationId}/simulate-build-failure` — Generates reproducible failing build fixtures (default: `EACCES_NODE_MODULES` failing at `npm ci --ignore-scripts --no-audit --no-fund`; also supports `NPM_DEPENDENCY_ERROR` and `PYTHON_DEPENDENCY_ERROR`) and opens a linked `CRITICAL` incident.
- `GET /api/applications/{applicationId}/builds` & `GET /api/builds/{buildId}` — Retrieves build history and build details.

---

## Deployments & Reverse Proxy Gateway (Stage 3)

- `POST /api/applications/{applicationId}/deploy` — Deploys a `SUCCESS` build (`201`, `409` if an active deployment already exists), allocates an ephemeral localhost port (`18000–18999`), creates a `DeploymentVersion` snapshot, and initializes recovery/rollback policies.
- `GET /api/applications/{applicationId}/deployments` & `GET /api/deployments/{deploymentId}` — Lists and inspects deployments.
- `GET /api/deployments/{deploymentId}/logs` — Returns runtime container log lines.
- `POST /api/deployments/{deploymentId}/stop` & `POST /api/deployments/{deploymentId}/restart` — Lifecycle state transitions with live telemetry recording.
- `POST /api/deployments/{deploymentId}/simulate-fault` — Injects controlled test faults (`CRASH_CONTAINER`, `HIGH_CPU`, `HIGH_MEMORY`, `HTTP_502`) to verify alerting, incidents, and self-healing.
- `DELETE /api/deployments/{deploymentId}` — Removes the deployment and cleans up telemetry/policy records.
- `ALL /apps/{deploymentId}/*` — Proxied application access route (`200` when `RUNNING`, `502` on simulated upstream fault, `503` when `STOPPED`/`FAILED`).

---

## Monitoring & Alerts (Stage 4)

- `GET /api/monitoring/overview?refresh=true` — Fleet health summary (`healthy_containers`, `warning_containers`, `critical_containers`, `active_alerts_count`, `items`).
- `GET /api/deployments/{deploymentId}/metrics?limit=60` — Time-series CPU, memory, network RX/TX, uptime, and restart metrics.
- `GET /api/deployments/{deploymentId}/health` — Executes and returns a live HTTP + container health check.
- `GET /api/monitoring/alerts` & `POST /api/monitoring/alerts/{alertId}/acknowledge` — Lists and acknowledges deduplicated alerts.
- `WS /api/monitoring/ws/{deploymentId}?token=...` — Live telemetry WebSocket stream (closes `4001` on invalid token).

---

## Self-Healing (Stage 5)

- `GET /api/self-healing/policies` & `GET /api/self-healing/policies/{deploymentId}` — Lists or retrieves per-deployment recovery policies.
- `PUT /api/self-healing/policies/{deploymentId}` — Configures `enabled`, `auto_recovery_enabled`, `permitted_actions` (`RESTART_CONTAINER`, `VERIFY_HEALTH`), `max_retries` (`1–10`), `cooldown_seconds` (`10–3600`), `verification_timeout_seconds` (`2–120`), and `reset_retry_count`.
- `GET /api/self-healing/events` & `GET /api/self-healing/events/{eventId}` — Lists recovery audit trail (`RECOVERED`, `FAILED`, `BLOCKED`) and summary counts.
- `POST /api/self-healing/deployments/{deploymentId}/recover` — Triggers manual recovery (`201` on execution, `409` if blocked by disabled policy, cooldown, or retry limit).

---

## Incident Intelligence (Stage 6)

- `GET /api/incidents?status=...&severity=...&deployment_id=...` — Lists categorized incidents (including `repair_attempts` recorded by AI Auto-Fix) with summary counts.
- `GET /api/incidents/{incidentId}` — Retrieves a single incident and its `repair_attempts` history.
- `POST /api/incidents/{incidentId}/analyze` & `GET /api/incidents/{incidentId}/analysis` — Generates and retrieves root-cause causes and recommended corrective actions (rule-based engine with optional server-side `OPENAI_API_KEY` enrichment).
- `POST /api/incidents/{incidentId}/resolve` — Marks an incident `RESOLVED` with operator notes.

---

## Rollback Management (Stage 7)

- `GET /api/applications/{applicationId}/versions` — Lists immutable `DeploymentVersion` snapshots (`version_number`, `image_tag`, `image_digest`, `verified_healthy`, `is_active`).
- `GET /api/rollback/policies` & `PUT /api/rollback/policies/{applicationId}` — Manages `enabled`, `auto_rollback_enabled`, `require_verified_healthy`, and `max_rollback_depth` (`1–20`).
- `GET /api/rollback/events` — Lists chronological rollback audit records.
- `POST /api/rollback/deployments/{deploymentId}/preview` — Validates rollback eligibility, depth, and `verified_healthy` policy gates.
- `POST /api/rollback/deployments/{deploymentId}/execute` — Promotes the target version, restarts cleanly, verifies post-rollback health (`HEALTHY`), resolves open incidents, and persists a `RollbackEvent`.

---

## AI Auto-Fix Engine (Stage 8)

- `GET /api/auto-fix/sessions` — Lists all AI Auto-Fix repair sessions, aggregate status counts (`awaiting_approval`, `applied`, `validation_failed`, `rejected`), and server-side model status (`ai_autofix_model`, `ai_provider_configured`).
- `GET /api/auto-fix/sessions/{sessionId}` — Retrieves a full AI Auto-Fix session including captured logs, structured diagnosis, unified & before/after diffs, and isolated validation checks.
- `POST /api/auto-fix/analyze` — Captures failing build/runtime logs (`build_id`, `incident_id`, `deployment_id`, `scenario`, or raw `build_logs`), generates a structured root-cause report (`error_category`, `error_message`, `root_cause`, `affected_files`, `recommended_fix`, `confidence_score`) via `@google/genai` (when `GEMINI_API_KEY` is configured) or the deterministic repair engine, applies minimal patches inside an ephemeral temp Git branch (`autofix/<id>`), runs security & inspection checks, automatically discards failed validations (`VALIDATION_FAILED`), records the attempt in incident `repair_attempts`, and never mutates the active workspace prior to approval.
- `POST /api/auto-fix/sessions/{sessionId}/approve` — Enforces `AWAITING_APPROVAL` and `validation_summary.all_passed === true` (`409` otherwise), transactionally merges validated patches into the active workspace with rollback-on-error protection, optionally triggers a clean rebuild (`trigger_rebuild`), updates incident repair history, and resolves the linked incident.
- `POST /api/auto-fix/sessions/{sessionId}/reject` — Discards the proposed patch, preserves the original workspace untouched, marks the session `REJECTED`, and records the rejection in incident `repair_attempts`.
