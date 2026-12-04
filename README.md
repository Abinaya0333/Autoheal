# AutoHealCloud

**AutoHealCloud** is a self-hosted mini-cloud hosting platform built for the **Clash of Commits** hackathon. Its goal is to build, run, isolate, monitor, and automatically roll back user repositories with AI-assisted diagnostics.

> **Current Status: Stage 1 — GitHub Repository Integration**
> Stage 1 adds public GitHub HTTPS repository validation, safe shallow cloning into isolated workspaces, PostgreSQL `applications` persistence (`READY` status), application listing, and detail inspection in the dark-themed React UI. Container builds, live routing, monitoring streams, and AI-driven rollback remain deferred to later stages.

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
│   │   ├── components/         # Reusable UI components (Sidebar, Header, Card, StatCard, etc.)
│   │   ├── pages/              # Route views (Dashboard, Applications, Deployments, Monitoring, Settings)
│   │   └── services/           # API client helpers (GET /api/health)
├── backend/                    # FastAPI control-plane API
│   ├── app/
│   │   ├── api/routes/         # API route handlers (health.py)
│   │   ├── core/               # Settings, SQLAlchemy database config, structured error handlers
│   │   └── main.py             # FastAPI application factory & CORS middleware
│   └── tests/                  # Pytest suite
├── infrastructure/             # Container and hosting infrastructure config
│   ├── docker-compose.yml      # PostgreSQL 16 service (localhost-bound, env-driven)
│   ├── postgres/               # Reserved for future DB init scripts
│   └── nginx/                  # Reserved for future reverse proxy config
├── documentation/              # Architecture and API reference docs
│   ├── architecture.md
│   └── api.md
├── .env.example                # Root environment variable template
└── .gitignore                  # Excludes .env, virtualenvs, node_modules, build artifacts
```

### Security Defaults (Stage 0)
- **No hardcoded credentials:** Database and service settings are loaded strictly from environment variables (`.env` is excluded from Git).
- **No Docker socket exposure:** `infrastructure/docker-compose.yml` runs only PostgreSQL and does not mount `/var/run/docker.sock`.
- **No untrusted code execution:** Repository cloning and container builds are disabled in Stage 0.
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
