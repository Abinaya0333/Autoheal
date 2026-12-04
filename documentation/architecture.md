# AutoHealCloud Architecture (Stage 1)

## Overview
AutoHealCloud separates the platform into four clear boundaries:

1. **Frontend (`frontend/`)** — A React + Vite + Tailwind CSS control plane featuring a responsive dark-mode layout, sidebar navigation (`Dashboard`, `Applications`, `Deployments`, `Monitoring`, `Settings`), live backend health probing, GitHub repository submission/validation/cloning workflow, real registered application listing, and application detail inspection.
2. **Backend (`backend/`)** — A FastAPI application (`app/main.py`) structured around:
   - `app/core/`: environment configuration, lazy SQLAlchemy engine/session management, schema initialization, and global JSON error handling.
   - `app/models/`: SQLAlchemy ORM `Application` model (`applications` table).
   - `app/schemas/`: Pydantic request/response contracts.
   - `app/services/`: GitHub URL/branch validation, accessibility checking, and isolated shallow cloning (`github_service.py`).
   - `app/api/routes/`: `/api/health` and `/api/applications/*` routes.
3. **Database & Workspaces (`infrastructure/`)** — PostgreSQL 16 via Docker Compose (`autohealcloud_net`, localhost-bound `127.0.0.1:5432`, persistent volume `autohealcloud_pgdata`, init SQL in `infrastructure/postgres/init/001_create_applications_table.sql`), plus isolated host-side clone workspaces under `WORKSPACE_ROOT` (excluded from Git).
4. **Documentation (`documentation/`)** — Architectural and API specifications maintained alongside the codebase.

## Stage Boundaries
- **Stage 0:** Foundation — UI shell, FastAPI health endpoint, environment-driven PostgreSQL config, Docker Compose DB service, documentation, and Git branches (`main`, `development`).
- **Stage 1 (Current):** GitHub Repository Integration — public GitHub HTTPS URL validation, accessibility verification, isolated shallow cloning, PostgreSQL `Application` registration (`READY`), listing, and details view.
- **Later Stages (Not Implemented Yet):**
  - Container build & runtime orchestration via Docker SDK for Python
  - Dynamic Nginx reverse-proxy routing
  - WebSocket telemetry/log streaming and automated rollback
  - GPT-4o-mini incident analysis
