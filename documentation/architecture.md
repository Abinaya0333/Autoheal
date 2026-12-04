# AutoHealCloud System Architecture

## 1. High-Level Layers

AutoHealCloud is organized into four cleanly separated boundaries:

1. **Frontend Control Plane (`frontend/`)** — React 18 + Vite 6 + Tailwind CSS dark operational dashboard implementing all 11 sections:
   - Overview Dashboard (`DashboardPage`)
   - Applications & Registration (`ApplicationsPage`)
   - Application Details (`ApplicationDetailsModal`)
   - Build Management & Logs (`ApplicationBuildPanel`)
   - Deployments & Runtime Logs (`ApplicationDeployPanel`, `DeploymentsPage`)
   - Monitoring & WebSocket Telemetry (`MonitoringPage`)
   - Self-Healing Policies & Audit (`SelfHealingPage`)
   - Incident Intelligence (`IncidentsPage`)
   - Rollback & Version Control (`RollbackPage`)
   - Settings & Security Baseline (`SettingsPage`)
2. **Backend Control Plane (`server.js` & `server/`)** — Single-process Express + `ws` server bound to `0.0.0.0:3000`:
   - `server/security.js`: SSRF-safe GitHub HTTPS URL & branch validation, UUID enforcement, `crypto.timingSafeEqual` token auth, and per-IP sliding-window rate limiting.
   - `server/inspector.js`: Static manifest parsing (`package.json`, lockfiles, `requirements.txt`, `pyproject.toml`), hardened non-root Dockerfile synthesis, and structured build log generation.
   - `server/diagnostics.js`: Evidence-grounded root-cause classification (`CONTAINER_EXIT`, `CPU_SATURATION`, `MEMORY_PRESSURE`, `HTTP_FAILURE`) with optional OpenAI enrichment.
   - `server/app.js`: Full REST API router, `/apps/{deploymentId}` reverse-proxy gateway, telemetry sampling, alert deduplication, self-healing policy enforcement, incident lifecycle, and rollback execution.
3. **Database & Container Infrastructure (`infrastructure/`)**:
   - PostgreSQL 16 DDL scripts (`infrastructure/postgres/init/001`–`006*.sql`) modeling `applications`, `builds`, `deployments`, `monitoring_metrics`, `health_checks`, `alerts`, `recovery_policies`, `recovery_events`, `incidents`, `incident_analyses`, `deployment_versions`, `rollback_policies`, and `rollback_events`.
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
Both runtime templates (`infrastructure/docker/Dockerfile.nodejs.template`) and dynamic Dockerfile generation (`server/inspector.js`) apply this pattern consistently.

---

## 3. Environment & Runtime Notes

- **Single-Port Hosting:** Port `3000` serves both the REST/WebSocket control plane and the built Vite static bundle (`frontend/dist`), eliminating cross-origin proxy issues in iframe/preview environments.
- **Standalone Execution vs Host Daemons:** When Docker Engine or PostgreSQL is not installed on the host container, the Node.js backend maintains deterministic in-memory state with seeded initial application/version data so all UI and API workflows function reliably while keeping SQL DDL (`001`–`006`) and Docker templates ready for host Compose deployment.
