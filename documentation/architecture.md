# AutoHealCloud Architecture (Stage 3)

## Overview
AutoHealCloud separates the platform into four clear boundaries:

1. **Frontend (`frontend/`)** — React + Vite + Tailwind CSS control plane (`Dashboard`, `Applications`, `Deployments`, `Monitoring`, `Settings`) providing GitHub repository submission, static project inspection, isolated Docker builds, runtime deployment lifecycle management (`Deploy`, `Stop`, `Restart`, `Remove`), and live access links.
2. **Backend (`backend/`)** — FastAPI application (`app/main.py`) structured around:
   - `app/core/`: environment configuration, lazy SQLAlchemy engine/session management, schema initialization, and global JSON error handling.
   - `app/models/`: SQLAlchemy ORM `Application` (`applications`), `Build` (`builds`), and `Deployment` (`deployments`) models.
   - `app/schemas/`: Pydantic request/response contracts.
   - `app/services/`:
     - `github_service.py`: GitHub URL/branch validation, accessibility checking, and isolated shallow cloning.
     - `project_inspector.py`: static manifest inspection for Node.js and Python, including safe runtime start-command detection.
     - `docker_builder.py`: Stage 2 isolated temporary Docker build container runner.
     - `image_service.py`: Stage 3 persistent Docker image builder using server-generated hardened Dockerfiles.
     - `deployment_service.py`: Stage 3 container deployment engine, localhost port allocator, lifecycle manager, and Nginx route generator.
   - `app/api/routes/`: `/api/health`, `/api/applications/*`, `/api/builds/*`, `/api/deployments/*`, and `/apps/{deployment_id}/` access proxy.
3. **Infrastructure (`infrastructure/`)** — PostgreSQL 16 via Docker Compose (`autohealcloud_net`), init DDL scripts (`infrastructure/postgres/init/`), and Nginx reverse-proxy config (`infrastructure/nginx/nginx.conf` + generated active route definitions in `infrastructure/nginx/generated/apps.conf`).
4. **Documentation (`documentation/`)** — Architectural and API specifications.

---

## Stage 3 Deployment Lifecycle & Port Allocation

1. **Pre-Flight Checks:**
   - Rejects malformed UUIDs (`400`), missing applications (`404`), missing workspaces (`400`), duplicate active deployments (`409`), and builds not in `SUCCESS` state (`400`).
2. **Image Management (`image_service.py`):**
   - Generates a server-controlled `Dockerfile` (ignoring any untrusted repo `Dockerfile`) for Node.js (`node:20-alpine`) or Python (`python:3.12-slim`) with non-root `1000:1000` user, `PORT=8080`, and `HOST=0.0.0.0`.
   - Builds and tags `autohealcloud/app-<app_prefix>:<build_prefix>` via Docker SDK and records `builds.image_tag`.
3. **Port Allocation & Container Startup (`deployment_service.py`):**
   - Scans `DEPLOY_PORT_MIN..DEPLOY_PORT_MAX` (`18000–18999`), skips ports reserved by active DB deployments, and verifies OS socket availability on `127.0.0.1`.
   - Publishes `8080/tcp` strictly to `("127.0.0.1", assigned_port)` (never `0.0.0.0`) on an isolated bridge network (`autohealcloud_apps_net`).
   - Applies non-root `1000:1000`, `privileged=False`, `cap_drop=["ALL"]`, `no-new-privileges:true`, memory (`256m`), CPU (`0.5` vCPU), PID (`64`) limits, `on-failure` restart policy (`MaximumRetryCount=3`), zero host mounts, and no Docker socket.
4. **Secure Application Access & Nginx Integration:**
   - `/apps/{deployment_id}/` validates `deployment_id`, verifies `deployment_status == RUNNING`, verifies `assigned_port` is within `18000–18999`, and proxies requests strictly to `127.0.0.1:{assigned_port}` without exposing Docker container internal IPs or host infrastructure ports.
   - `sync_nginx_routes()` regenerates `infrastructure/nginx/generated/apps.conf` with active `RUNNING` routes only; stopped, failed, and deleted deployments are immediately excluded.

## Limitations (Stage 3)
- Live health telemetry streams, automated crash recovery, AI diagnostics (GPT-4o-mini), and automated rollback are deferred to Stage 4+.
- Automated `pytest` persistence runs against an isolated temporary SQLite DB via `dependency_overrides[get_db]`; PostgreSQL DDL is provided in `infrastructure/postgres/init/001..003*.sql`.
