# AutoHealCloud Architecture (Stage 0)

## Overview
AutoHealCloud separates the platform into four clear boundaries:

1. **Frontend (`frontend/`)** — A React + Vite + Tailwind CSS single-page control plane featuring a responsive dark-mode layout, sidebar navigation (`Dashboard`, `Applications`, `Deployments`, `Monitoring`, `Settings`), reusable UI primitives, and live backend health probing.
2. **Backend (`backend/`)** — A FastAPI application (`app/main.py`) structured around `app/core/` (environment configuration, lazy SQLAlchemy engine/session setup, global JSON error handling) and `app/api/routes/` (versioned/prefixed `/api` routes).
3. **Database (`infrastructure/docker-compose.yml`)** — PostgreSQL 16 running on a dedicated Docker bridge network (`autohealcloud_net`), bound to `127.0.0.1` on the host, with persistent storage in `autohealcloud_pgdata`.
4. **Documentation (`documentation/`)** — Architectural and API specifications maintained alongside the codebase.

## Stage Boundaries
- **Stage 0 (Current):** Foundation only — UI shell, FastAPI health endpoint, environment-driven PostgreSQL config, Docker Compose DB service, documentation, and Git branch setup (`main` and `development`).
- **Later Stages (Not Implemented Yet):**
  - GitHub repository ingestion and isolated build sandboxes
  - Container lifecycle management via Docker SDK for Python
  - Dynamic Nginx reverse-proxy routing
  - WebSocket telemetry/log streaming and automated rollback
  - GPT-4o-mini incident analysis
