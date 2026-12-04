# AutoHealCloud

**AutoHealCloud** is a self-hosted mini-cloud hosting platform built for the **Clash of Commits** hackathon. Its goal is to build, run, isolate, monitor, and automatically roll back user repositories with AI-assisted diagnostics.

> **Current Status: Stage 5 — Automated Self-Healing Engine**
> Stage 5 adds confirmed failure detection integrated with Stage 4 monitoring/alerts, configurable per-deployment `RecoveryPolicy` rules (enabled, automatic/manual mode, retry limits, cooldowns, verification timeout), controlled recovery execution (`RESTART_CONTAINER`, `VERIFY_HEALTH`) with container ownership verification, `RecoveryEvent` audit history, and the React Self-Healing dashboard. AI-assisted diagnostics and automated deployment rollback belong to Stage 6+.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| **Frontend** | React 18, Vite, Tailwind CSS, Lucide Icons |
| **Backend** | Python 3.12, FastAPI, Uvicorn, Pydantic Settings, SQLAlchemy, Psycopg, Docker SDK for Python |
| **Database** | PostgreSQL 16 (via Docker Compose) |
| **Infrastructure** | Docker, Docker Compose *(Nginx & WebSockets in later stages)* |
| **AI Diagnostics** | GPT-4o-mini API *(later stage)* |

---

## Project Architecture

```text
AutoHealCloud/
├── frontend/                   # React + Vite + Tailwind CSS dark dashboard
│   ├── src/
│   │   ├── components/         # Reusable UI components (Sidebar, Header, Card, BuildPanel, etc.)
│   │   ├── pages/              # Route views (Dashboard, Applications, Deployments, Monitoring, Settings)
│   │   └── services/           # API client helpers (/api/health, /api/applications, /api/builds)
├── backend/                    # FastAPI control-plane API
│   ├── app/
│   │   ├── api/routes/         # API route handlers (health.py, applications.py, builds.py)
│   │   ├── core/               # Settings, SQLAlchemy database config, structured error handlers
│   │   ├── models/             # ORM models (Application, Build)
│   │   ├── schemas/            # Pydantic schemas
│   │   ├── services/           # GitHub service, project inspector, isolated Docker builder
│   │   └── main.py             # FastAPI application factory, lifespan & CORS middleware
│   └── tests/                  # Pytest suite
├── infrastructure/             # Container and hosting infrastructure config
│   ├── docker-compose.yml      # PostgreSQL 16 service (localhost-bound, env-driven)
│   ├── postgres/init/          # PostgreSQL DDL initialization scripts
│   └── nginx/                  # Reserved for future reverse proxy config
├── documentation/              # Architecture and API reference docs
│   ├── architecture.md
│   └── api.md
├── .env.example                # Root environment variable template
└── .gitignore                  # Excludes .env, workspaces/, virtualenvs, node_modules, dist/
```

### Security Controls (Stage 0–2)
- **No hardcoded credentials:** Database and service settings are loaded strictly from environment variables (`.env` is excluded from Git).
- **Safe GitHub integration:** Only public `https://github.com/<owner>/<repo>` URLs are permitted, using non-interactive `git` subprocesses without credential helpers or shell invocation.
- **Static inspection:** `package.json`, lockfiles, `requirements.txt`, and `pyproject.toml` are parsed statically without executing package scripts on the host.
- **Isolated container builds:** Builds run inside temporary non-root (`1000:1000`) Docker containers with `privileged=False`, `cap_drop=["ALL"]`, `no-new-privileges`, CPU/memory/PID/timeout limits, no host volume mounts, and no Docker socket exposure.
- **Localhost binding & CORS:** PostgreSQL binds to `127.0.0.1` by default, and CORS is restricted to local frontend dev origins.

For deeper design notes, see [documentation/architecture.md](documentation/architecture.md).

---

## Installation Instructions

### Prerequisites
- **Node.js** 20+ and **npm**
- **Python** 3.11+
- **Docker** and **Docker Compose**

### 1. Configure Environment Variables
Copy the root environment template and set strong local credentials:

```bash
cp .env.example .env
```

Update `POSTGRES_PASSWORD` (and any custom ports/hosts) inside `.env`.

### 2. Install Frontend Dependencies
```bash
cd frontend
npm install
```

### 3. Install Backend Dependencies
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements.txt
```

---

## Startup Instructions

### 1. Start PostgreSQL (Docker Compose)
Run from the repository root using the root `.env` file:

```bash
docker compose --env-file .env -f infrastructure/docker-compose.yml up -d
```

### 2. Start the Backend API
From `backend/` (with your virtual environment active):

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### 3. Start the Frontend Dashboard
From `frontend/`:

```bash
npm run dev
```

Open `http://127.0.0.1:5173` in your browser. Vite proxies `/api/*` requests to `http://127.0.0.1:8000` during local development.

---

## API Documentation

Full endpoint details are available in [documentation/api.md](documentation/api.md).

### `GET /api/health`
Verifies that the FastAPI control-plane service is running.

**Response (`200 OK`):**
```json
{
  "status": "healthy",
  "service": "auto-heal-cloud"
}
```

### Stage 1–3 Endpoints
- `POST /api/applications/validate` — Validate a public GitHub HTTPS URL and remote accessibility.
- `POST /api/applications/clone` — Shallow-clone a repository into an isolated UUID workspace.
- `POST /api/applications` — Register a cloned application in PostgreSQL (`READY`).
- `GET /api/applications` & `GET /api/applications/{application_id}` — List and inspect registered applications.
- `POST /api/applications/{application_id}/inspect` — Statically detect framework, package manager, build commands, and start entrypoints.
- `POST /api/applications/{application_id}/build` — Create a build record (`PENDING -> INSPECTING -> BUILDING -> SUCCESS | FAILED`) and build inside an isolated Docker container.
- `GET /api/applications/{application_id}/builds` & `GET /api/builds/{build_id}` — Retrieve build history and individual build details.
- `POST /api/applications/{application_id}/deploy` — Build/reuse a persistent Docker image from a `SUCCESS` build and launch a hardened container (`PENDING -> DEPLOYING -> RUNNING | FAILED`).
- `GET /api/applications/{application_id}/deployments` & `GET /api/deployments/{deployment_id}` — Retrieve deployment history and details.
- `POST /api/deployments/{deployment_id}/stop` & `POST /api/deployments/{deployment_id}/restart` — Stop or restart a deployed container.
- `DELETE /api/deployments/{deployment_id}` — Force-remove a deployed container and delete its record.
- `ANY /apps/{deployment_id}/{path}` — Validated reverse-proxy gateway to `RUNNING` application containers.
- `GET /api/deployments/{deployment_id}/metrics` & `GET /api/deployments/{deployment_id}/health` — Authenticated metric history and live health probe.
- `GET /api/monitoring/overview`, `GET /api/monitoring/alerts`, & `POST /api/monitoring/alerts/{alert_id}/acknowledge` — Fleet overview and alert management.
- `WS /api/monitoring/ws/{deployment_id}` — Authenticated real-time telemetry WebSocket stream.
- `GET /api/self-healing/policies`, `GET /api/self-healing/policies/{deployment_id}`, & `PUT /api/self-healing/policies/{deployment_id}` — Manage per-deployment recovery policies.
- `GET /api/self-healing/events` & `GET /api/self-healing/events/{event_id}` — Inspect self-healing audit trail and summary counts.
- `POST /api/self-healing/deployments/{deployment_id}/recover` — Trigger manual recovery subject to policy, ownership, cooldown, and retry limits.
- `GET /api/incidents`, `GET /api/incidents/{incident_id}`, `POST /api/incidents/{incident_id}/analyze`, `GET /api/incidents/{incident_id}/analysis`, `POST /api/incidents/{incident_id}/resolve` — Evidence-grounded incident diagnosis (`GPT-4o-mini` / OpenAI-compatible AI or deterministic rule-based fallback).
- `GET /api/applications/{application_id}/versions` — Persistent deployment version history with SHA256 image identities and `verified_healthy` tracking.
- `GET /api/rollback/policies`, `PUT /api/rollback/policies/{application_id}`, `GET /api/rollback/events`, `POST /api/rollback/deployments/{deployment_id}/preview`, `POST /api/rollback/deployments/{deployment_id}/execute` — Controlled rollback planning, policy guardrails, health-verified container promotion, and audit history.
