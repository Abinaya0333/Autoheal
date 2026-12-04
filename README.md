# AutoHealCloud

**AutoHealCloud** is a self-hosted mini-cloud control plane designed to validate public GitHub repositories, statically inspect project manifests, generate hardened non-root Dockerfiles, manage isolated deployments, stream real-time container telemetry, detect and diagnose incidents, execute policy-bounded self-healing, and perform safe version rollbacks.

> **Status: Stage 7 Complete (Full Control Plane & Verified Delivery)**

---

## Technology Stack

| Layer | Technology & Rationale |
| --- | --- |
| **Frontend** | React 18, Vite 6, Tailwind CSS, Lucide Icons — responsive dark control plane covering all 11 operational workflows. |
| **Backend Control Plane** | Node.js 22, Express 4, `ws` WebSockets — single-process control plane serving REST APIs, real-time monitoring streams, `/apps/{id}` proxy routing, and static frontend assets on port `3000`. |
| **Database Schema** | PostgreSQL 16 (`infrastructure/postgres/init/001`–`006*.sql`) — relational DDL covering applications, builds, deployments, monitoring metrics, self-healing policies/events, incidents, analyses, deployment versions, and rollback policies/events. |
| **Container Templates** | Hardened non-root Docker templates (`infrastructure/docker/Dockerfile.nodejs.template`, `Dockerfile.python.template`) — runs as `USER 1000:1000` with `cap_drop=ALL`, `no-new-privileges`, and pre-chowned `/app` & `/app/node_modules`. |
| **Testing** | Node.js built-in test runner (`node --test tests/*.test.mjs`) + Vite production build (`npm run build`) + syntax validation (`npm run lint`). |

---

## Project Architecture

```text
AutoHealCloud/
├── server.js                           # HTTP + WebSocket entrypoint (0.0.0.0:3000)
├── server/
│   ├── app.js                          # Express REST API, proxy gateway, seeded state, telemetry engine
│   ├── security.js                     # Env config, SSRF/URL/branch validation, timing-safe auth, rate limiter
│   ├── inspector.js                    # Static manifest parser, non-root Dockerfile generator, build logs
│   └── diagnostics.js                  # Evidence-grounded rule + optional OpenAI incident diagnostics
├── frontend/
│   ├── index.html
│   └── src/
│       ├── components/                 # Sidebar, Header, Card, StatCard, StatusBadge, ConfirmModal, ToastContainer,
│       │                               # ApplicationBuildPanel, ApplicationDeployPanel, ApplicationDetailsModal,
│       │                               # monitoring/*, self-healing/*
│       ├── pages/                      # DashboardPage, ApplicationsPage, DeploymentsPage, MonitoringPage,
│       │                               # SelfHealingPage, IncidentsPage, RollbackPage, SettingsPage
│       └── services/api.js             # Unified REST + WebSocket client
├── infrastructure/
│   ├── docker/
│   │   ├── Dockerfile.nodejs.template  # Hardened Node.js template (chown before USER 1000:1000)
│   │   └── Dockerfile.python.template  # Hardened Python template (UID 1000:1000)
│   ├── docker-compose.yml              # PostgreSQL 16 + Nginx reference compose
│   ├── nginx/                          # Reverse proxy reference configuration
│   └── postgres/init/                  # 001..006 PostgreSQL DDL initialization scripts
├── tests/
│   ├── api.test.mjs                    # API, security, non-root Dockerfile, self-healing, incidents & rollback tests
│   └── frontend.test.mjs               # UI section coverage, SQL schema, and Docker template verification
├── documentation/
│   ├── api.md                          # Complete REST & WebSocket endpoint reference
│   └── architecture.md                 # System design, security hardening, and non-root Docker fix
├── .env.example                        # Root environment variable template (no secrets)
└── package.json                        # Unified scripts: dev, build, start, test, lint
```

---

## Security & Container Hardening

- **No Hardcoded Secrets:** All runtime tokens and settings come from environment variables; `.env` is excluded from Git and packaging.
- **Timing-Safe Auth & Rate Limiting:** Protected telemetry, self-healing, incident, and rollback routes enforce `MONITORING_API_TOKEN` via `crypto.timingSafeEqual` (when configured) and sliding-window rate limiting (`429`).
- **Strict Repository & Input Validation:** Only public `https://github.com/<owner>/<repo>` URLs are allowed; private IPs (`127.0.0.1`, `169.254.169.254`), non-HTTPS schemes, path traversal (`..`), invalid UUIDs, and unsafe Git branch characters are rejected with `400`.
- **Non-Root Container Permission Fix (`/app/node_modules`):** Both generated Dockerfiles and `infrastructure/docker/Dockerfile.nodejs.template` create UID/GID `1000` (`appuser`), run `mkdir -p /app /app/node_modules && chown -R 1000:1000 /app` **before** `USER 1000:1000`, and copy files with `--chown=1000:1000` so `npm ci` / `npm install` never fails with `EACCES`.

---

## Running & Testing Locally

### Install & Start

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:3000`.

### Run Automated Verification

```bash
npm test
npm run lint
npm run build
```

> **Note:** When running inside sandboxes without a Docker daemon or live PostgreSQL service, AutoHealCloud executes builds, runtime lifecycles, telemetry streaming, incident diagnostics, and rollbacks cleanly in-memory while keeping `infrastructure/postgres/init/001`–`006*.sql` and `infrastructure/docker/*.template` aligned for host PostgreSQL + Docker deployments.

For full endpoint contracts and architecture details, see [documentation/api.md](documentation/api.md) and [documentation/architecture.md](documentation/architecture.md).
