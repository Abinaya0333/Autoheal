# AutoHealCloud Architecture (Stage 2)

## Overview
AutoHealCloud separates the platform into four clear boundaries:

1. **Frontend (`frontend/`)** — A React + Vite + Tailwind CSS control plane featuring a responsive dark-mode layout, sidebar navigation (`Dashboard`, `Applications`, `Deployments`, `Monitoring`, `Settings`), live backend health probing, GitHub repository submission/cloning, and Stage 2 project inspection, isolated build triggering, and build history views.
2. **Backend (`backend/`)** — A FastAPI application (`app/main.py`) structured around:
   - `app/core/`: environment configuration, lazy SQLAlchemy engine/session management, schema initialization, and global JSON error handling.
   - `app/models/`: SQLAlchemy ORM `Application` (`applications`) and `Build` (`builds`) models.
   - `app/schemas/`: Pydantic request/response contracts for applications and builds.
   - `app/services/`:
     - `github_service.py`: GitHub URL/branch validation, accessibility checking, and isolated shallow cloning.
     - `project_inspector.py`: static manifest inspection for Node.js (`package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) and Python (`requirements.txt`, `pyproject.toml`), plus `Dockerfile` awareness.
     - `docker_builder.py`: Docker SDK isolated build container runner.
   - `app/api/routes/`: `/api/health`, `/api/applications/*`, and `/api/builds/*` routes.
3. **Database & Workspaces (`infrastructure/`)** — PostgreSQL 16 via Docker Compose (`autohealcloud_net`, localhost-bound `127.0.0.1:5432`, persistent volume `autohealcloud_pgdata`, init SQL scripts in `infrastructure/postgres/init/`), plus isolated host-side clone workspaces under `WORKSPACE_ROOT` (excluded from Git).
4. **Documentation (`documentation/`)** — Architectural and API specifications maintained alongside the codebase.

---

## Stage 2 Build Engine Lifecycle

1. **Static Project Inspection (`POST /api/applications/{application_id}/inspect`):**
   - Verifies the registered application exists and has a valid cloned workspace.
   - Reads only regular non-symlink manifest files inside the workspace root (`package.json`, lockfiles, `requirements.txt`, `pyproject.toml`, `Dockerfile`) capped at 512 KB.
   - Never executes package scripts or repository code on the host.
   - Identifies `detected_framework` (`nodejs`, `python`, or `unsupported`), `package_manager` (`npm`, `pnpm`, `yarn`, `pip`, `poetry`), install command, and optional `build` command.
2. **Build Record Lifecycle (`POST /api/applications/{application_id}/build`):**
   - Creates a `builds` row in PostgreSQL with `build_status = PENDING`.
   - Transitions to `INSPECTING` (`build_started_at` recorded) and runs static inspection.
   - If unsupported or missing dependency configuration, marks `build_status = FAILED` with `build_error_summary`.
   - Otherwise transitions to `BUILDING` and runs `run_isolated_docker_build(...)`.
   - Updates `build_status` to `SUCCESS` or `FAILED` with `build_completed_at` and sanitized `build_error_summary`.
3. **Isolated Container Security Controls:**
   - Workspace files (excluding `.git` and symlinks) are copied via in-memory tar archive (`put_archive`) into `/workspace` — **zero host directories are mounted** and the **Docker socket is never exposed** to build containers.
   - Containers run as non-root `1000:1000` with `privileged=False`, `cap_drop=["ALL"]`, `security_opt=["no-new-privileges:true"]`, `network_mode="bridge"` (never `host`), CPU (`nano_cpus`), memory (`mem_limit`), PID (`pids_limit`), and timeout limits.
   - Temporary containers are force-removed in a `finally` block on completion, failure, or timeout.

## Supported Frameworks & Limitations (Stage 2)
- **Supported:**
  - **Node.js (`node:20-alpine`):** `package.json` with dependencies or lockfile (`npm` via `package-lock.json`, `pnpm` via `pnpm-lock.yaml`, `yarn` via `yarn.lock`). Runs `--ignore-scripts` install and optional `scripts.build` if defined.
  - **Python (`python:3.12-slim`):** `requirements.txt` or PEP 621 `pyproject.toml` (`[project].dependencies`) via `pip`.
- **Unsupported / Limitations:**
  - Dockerfile-only repositories, Poetry-only repositories without `requirements.txt`, repositories missing dependency declarations, and other languages (Go, Rust, etc.) are rejected cleanly as `unsupported`.
  - Docker Desktop / Docker Engine daemon must be running on the host for container builds to execute.
  - Live URL routing, Nginx reverse proxy, runtime container orchestration, WebSocket streaming, AI repair, and rollback are deferred to Stage 3+.
