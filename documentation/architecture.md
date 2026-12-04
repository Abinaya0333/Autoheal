# AutoHealCloud Architecture (Stage 4)

## Overview
AutoHealCloud separates the platform into four clear boundaries:

1. **Frontend (`frontend/`)** — React + Vite + Tailwind CSS control plane (`Dashboard`, `Applications`, `Deployments`, `Monitoring`, `Settings`) providing GitHub repository onboarding, project inspection, isolated Docker builds, runtime deployment lifecycle management, and real-time monitoring charts & alert management.
2. **Backend (`backend/`)** — FastAPI application (`app/main.py`) structured around:
   - `app/core/`: environment configuration, SQLAlchemy engine/session management, global JSON error handling, and Stage 4 monitoring authentication/rate limiting (`monitoring_security.py`).
   - `app/models/`: `Application`, `Build`, `Deployment`, `MonitoringMetric`, `HealthCheck`, and `Alert`.
   - `app/schemas/`: Pydantic request/response contracts.
   - `app/services/`:
     - `github_service.py`, `project_inspector.py`, `docker_builder.py` (Stages 1–2)
     - `image_service.py`, `deployment_service.py` (Stage 3)
     - `monitoring_service.py`: Docker `stats(stream=False)` metrics, HTTP health probing, and retention pruning.
     - `health_service.py`: `HEALTHY` / `WARNING` / `CRITICAL` / `UNKNOWN` classification with sustained-breach and consecutive-failure confirmation.
     - `alert_service.py`: Deduplicated incident alerts and automatic resolution on recovery.
     - `monitoring_hub.py`: Shared asyncio WebSocket telemetry hub (one collector task per subscribed deployment).
   - `app/api/routes/`: `/api/health`, `/api/applications/*`, `/api/builds/*`, `/api/deployments/*`, `/api/monitoring/*`, `/api/monitoring/ws/{deployment_id}`, and `/apps/{deployment_id}/`.
3. **Infrastructure (`infrastructure/`)** — PostgreSQL 16 via Docker Compose (`autohealcloud_net`), init DDL scripts (`001..004*.sql`), and Nginx reverse-proxy config.
4. **Documentation (`documentation/`)** — Architectural and API specifications.

---

## Stage 4 Monitoring, Health & Alert Architecture

### 1. Metrics Collection (`monitoring_service.py`)
- Uses non-streaming Docker SDK calls (`container.stats(stream=False)` + `container.reload()`) on configurable intervals (`MONITORING_INTERVAL_SECONDS=5`) rather than unbounded streams.
- **CPU %:** `(cpu_delta / system_delta) * online_cpus * 100.0` from `cpu_stats` and `precpu_stats`.
- **Memory Usage & %:** `(usage - inactive_file_or_cache) / limit * 100.0` supporting both cgroups v1 and v2.
- **Network I/O:** Summed `rx_bytes` and `tx_bytes` across all container interfaces.
- **State, Uptime, Restarts, Exit Code:** Extracted from `State.Status`, `State.StartedAt`, `RestartCount`, `State.ExitCode`, and `State.Health.Status`.
- **HTTP Health Probe:** Bounded 3-second `GET http://127.0.0.1:<assigned_port>/` within `[DEPLOY_PORT_MIN, DEPLOY_PORT_MAX]`.

### 2. Health Classification (`health_service.py`)
- `UNKNOWN`: Docker daemon unavailable.
- `CRITICAL`: Container `exited`/`dead`/`missing`/`stopped`, confirmed HTTP health failures (`>= MONITORING_HEALTH_FAILURE_CONFIRMATION_COUNT`, default `2`), critical memory (`>= 90%`), or sustained critical CPU (`>= 90%` for `>= MONITORING_SUSTAINED_BREACH_COUNT`, default `3` samples).
- `WARNING`: Transient single HTTP failure, elevated CPU (`>= 70%`), or elevated memory (`>= 75%`).
- `HEALTHY`: Container running, HTTP probe `< 500`, and resources below warning thresholds.

### 3. Alert Engine & Retention
- **Deduplication:** Open alerts are keyed by `(deployment_id, alert_type, resolved=False)` so continuing incidents update severity/description rather than spamming duplicate alerts.
- **Auto-Resolution:** Resource, availability, and stop alerts automatically resolve once the underlying condition recovers; `CONTAINER_RESTART` fires when `restart_count` increases.
- **Retention:** `prune_old_monitoring_records()` removes records older than `MONITORING_RETENTION_HOURS` (default `24h`) and caps per-deployment records at `MONITORING_MAX_RECORDS_PER_DEPLOYMENT` (default `500`).

### 4. WebSocket Streaming & Security
- All REST and WebSocket monitoring routes require `MONITORING_API_TOKEN` (`X-Monitoring-Token`, `Authorization: Bearer`, or `?token=...`), verify optional `application_id` ownership (`403` / WS `4003`), and enforce per-client sliding-window rate limits (`429` / WS `4029`).
- `MonitoringHub` runs at most **one** background collector task per active `deployment_id` shared across all connected dashboard clients and cancels it immediately when the last subscriber disconnects.

## Limitations (Stage 4)
- Automated healing actions (auto-restart policies triggered by alerts, AI incident analysis with `GPT-4o-mini`, and automated deployment rollback) belong to Stage 5 and are not active yet.
- Automated `pytest` persistence runs against an isolated temporary SQLite DB via `dependency_overrides[get_db]`; PostgreSQL DDL is provided in `infrastructure/postgres/init/001..004*.sql`.
