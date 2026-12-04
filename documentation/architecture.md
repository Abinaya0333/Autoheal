# AutoHealCloud System Architecture

## 1. High-Level Layers

AutoHealCloud is organized into four cleanly separated boundaries:

1. **Frontend Control Plane (`frontend/`)** — React 18 + Vite 6 + Tailwind CSS dark operational dashboard implementing all 12 sections:
   - Overview Dashboard (`DashboardPage`)
   - Applications & Registration (`ApplicationsPage`)
   - Application Details (`ApplicationDetailsModal`)
   - Build Management & Logs (`ApplicationBuildPanel`)
   - Deployments & Runtime Logs (`ApplicationDeployPanel`, `DeploymentsPage`)
   - Monitoring & WebSocket Telemetry (`MonitoringPage`)
   - Self-Healing Policies & Audit (`SelfHealingPage`)
   - Incident Intelligence & Repair History (`IncidentsPage`)
   - Rollback & Version Control (`RollbackPage`)
   - AI Auto-Fix & Diff Approval (`AiAutoFixPage`)
   - Settings & Security Baseline (`SettingsPage`)
2. **Backend Control Plane (`server.js` & `server/`)** — Single-process Express + `ws` server bound to `0.0.0.0:3000`:
   - `server/security.js`: SSRF-safe GitHub HTTPS URL & branch validation, allowlisted relative repair path enforcement (`validateRelativeRepairPath`), UUID enforcement, `crypto.timingSafeEqual` token auth, and per-IP sliding-window rate limiting.
   - `server/inspector.js`: Static manifest parsing (`package.json`, lockfiles, `requirements.txt`, `pyproject.toml`), hardened non-root Dockerfile synthesis, and structured build log generation.
   - `server/diagnostics.js`: Evidence-grounded root-cause classification (`CONTAINER_EXIT`, `CPU_SATURATION`, `MEMORY_PRESSURE`, `HTTP_FAILURE`) with optional OpenAI enrichment.
   - `server/autofix.js`: AI Auto-Fix Engine integrating `@google/genai` (configured via `GEMINI_API_KEY` and `AI_AUTOFIX_MODEL`) + deterministic fallback, isolated ephemeral Git branch (`autofix/<id>`) patch verification, non-root security enforcement, and LCS unified diffs.
   - `server/app.js`: Full REST API router, `/apps/{deploymentId}` reverse-proxy gateway, telemetry sampling, alert deduplication, self-healing policy enforcement, incident lifecycle, rollback execution, and approval-gated AI Auto-Fix merge & rebuild.
3. **Database & Container Infrastructure (`infrastructure/`)**:
   - PostgreSQL 16 DDL scripts (`infrastructure/postgres/init/001`–`007*.sql`) modeling `applications`, `builds`, `deployments`, `monitoring_metrics`, `health_checks`, `alerts`, `recovery_policies`, `recovery_events`, `incidents`, `incident_analyses`, `deployment_versions`, `rollback_policies`, `rollback_events`, and `autofix_sessions`.
   - Hardened non-root Docker templates (`infrastructure/docker/Dockerfile.nodejs.template`, `Dockerfile.python.template`).
4. **Automated Verification (`tests/`)**:
   - `tests/api.test.mjs` and `tests/frontend.test.mjs` run via Node's native test runner (`npm test`).

---

## 2. Non-Root Node.js Docker Permission Fix

Earlier container builds running `npm ci` or `npm install` after `USER 1000:1000` failed with `EACCES: permission denied, mkdir '/app/node_modules'` when `WORKDIR /app` was implicitly created as `root:root`.

AutoHealCloud resolves this cleanly without sacrificing least privilege:
```dockerfile
RUN addgroup -S -g 1000 appgroup \
  && adduser -S -u 1000 -G appgroup appuser \
  && mkdir -p /app /app/node_modules \
  && chown -R 1000:1000 /app

WORKDIR /app
USER 1000:1000
COPY --chown=1000:1000 package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY --chown=1000:1000 . .
```
Both runtime templates (`infrastructure/docker/Dockerfile.nodejs.template`) and dynamic Dockerfile generation (`server/inspector.js`, `server/autofix.js`) apply this pattern consistently.

---

## 3. AI Auto-Fix Isolated Repair Lifecycle

1. **Failure Capture:** Reads complete build or runtime logs from failed builds (`build_id`), active incidents (`incident_id`), deployments, or submitted payloads and identifies the failing stage (e.g., `[Step 5/6] RUN npm ci --ignore-scripts --no-audit --no-fund`).
2. **Structured Root-Cause Report:** Outputs `error_category`, `error_message`, `root_cause`, `affected_files`, `recommended_fix`, and `confidence_score`.
3. **Ephemeral Branch Validation:** Copies workspace files into `os.tmpdir()/autoheal-autofix-*`, runs `git init -b main` and `git checkout -b autofix/<id>`, applies allowlisted minimal patches only inside the temp directory, enforces non-root security checks, and re-runs workspace inspection and Dockerfile build checks.
4. **Fail-Safe Discard & Approval Gate:** Failed validations automatically discard the patch and set `VALIDATION_FAILED`. Passing validations wait at `AWAITING_APPROVAL` with before/after & unified diffs until the operator approves merge + rebuild or explicitly rejects. Every attempt is recorded on the linked incident's `repair_attempts` audit log.

---

## 4. Environment & Runtime Notes

- **Single-Port Hosting:** Port `3000` serves both the REST/WebSocket control plane and the built Vite static bundle (`frontend/dist`), eliminating cross-origin proxy issues in iframe/preview environments.
- **Standalone Execution vs Host Daemons:** When Docker Engine or PostgreSQL is not installed on the host container, the Node.js backend maintains deterministic in-memory state with seeded initial application/version data so all UI and API workflows function reliably while keeping SQL DDL (`001`–`007`) and Docker templates ready for host Compose deployment.
