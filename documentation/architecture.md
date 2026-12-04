# AutoHealCloud Architecture (Stage 5)

## Overview
AutoHealCloud separates the platform into four clear boundaries:

1. **Frontend (`frontend/`)** — React + Vite + Tailwind CSS control plane (`Dashboard`, `Applications`, `Deployments`, `Monitoring`, `Self-Healing`, `Settings`) providing GitHub repository onboarding, static project inspection, isolated Docker builds, runtime deployment lifecycle management, real-time monitoring charts, and automated self-healing policy/history controls.
2. **Backend (`backend/`)** — FastAPI application (`app/main.py`) structured around:
   - `app/core/`: environment configuration, SQLAlchemy engine/session management, global JSON error handling, and monitoring/self-healing authentication & rate limiting (`monitoring_security.py`).
   - `app/models/`: `Application`, `Build`, `Deployment`, `MonitoringMetric`, `HealthCheck`, `Alert`, `RecoveryPolicy`, and `RecoveryEvent`.
   - `app/schemas/`: Pydantic request/response contracts.
   - `app/services/`:
     - `github_service.py`, `project_inspector.py`, `docker_builder.py` (Stages 1–2)
     - `image_service.py`, `deployment_service.py` (Stage 3)
     - `monitoring_service.py`, `health_service.py`, `alert_service.py`, `monitoring_hub.py` (Stage 4)
     - `self_healing_service.py`: Stage 5 confirmed failure detection, recovery policy enforcement, concurrency locking, container ownership checks, controlled restart, and health verification.
   - `app/api/routes/`: `/api/health`, `/api/applications/*`, `/api/builds/*`, `/api/deployments/*`, `/api/monitoring/*`, `/api/self-healing/*`, and `/apps/{deployment_id}/`.
3. **Infrastructure (`infrastructure/`)** — PostgreSQL 16 via Docker Compose (`autohealcloud_net`), init DDL scripts (`001..005*.sql`), and Nginx reverse-proxy config.
4. **Documentation (`documentation/`)** — Architectural and API specifications.

---

## Stage 5 Automated Self-Healing Lifecycle

1. **Confirmed Failure Detection (`detect_confirmed_failure`):**
   - Consumes Stage 4 `MonitoringMetric`, `HealthCheck`, and `Alert` records — never duplicates telemetry collection.
   - Ignores `HEALTHY`, `UNKNOWN` (Docker unavailable), manually `STOPPED` deployments, and single transient `WARNING` checks.
   - Triggers only on confirmed conditions: unexpected container stop (`exited`/`dead`/`missing`/`stopped`), repeated consecutive HTTP failures (`>= MONITORING_HEALTH_FAILURE_CONFIRMATION_COUNT`), sustained critical CPU (`HIGH_CPU_CRITICAL`), or unexpected restart loops.
2. **Policy & Loop Protection (`RecoveryPolicy`):**
   - Enforces `enabled`, `auto_recovery_enabled`, `permitted_actions` (`RESTART_CONTAINER`, `VERIFY_HEALTH`), `max_retries` (`1..10`), `cooldown_seconds` (`10..3600`), and `verification_timeout_seconds` (`2..120`).
   - Per-deployment in-memory lock (`_active_recovery_deployments`) + database `PENDING`/`RUNNING` guard prevent concurrent duplicate recovery operations.
   - Exhausted retries (`retry_count >= max_retries`) or active cooldowns record `BLOCKED` audit events and stop automatic loops until operator intervention (`reset_retry_count`).
3. **Controlled Execution & Verification (`execute_recovery`):**
   - Verifies container management labels (`autohealcloud.managed == "true"` and `autohealcloud.deployment_id == deployment.deployment_id`) before calling `container.restart(timeout=10)`.
   - Polls Stage 4 `record_monitoring_sample()` within `verification_timeout_seconds` and marks `RECOVERED` only when health verification confirms `HEALTHY` and `container_status == "running"`; otherwise marks `FAILED`.
   - `MonitoringHub` triggers background recovery via an independent `asyncio.create_task()` so WebSocket telemetry collection is never blocked.

## Limitations (Stage 5)
- Recovery actions are scoped to `RESTART_CONTAINER` and `VERIFY_HEALTH`; image rebuilds, automated rollback to previous builds, and `GPT-4o-mini` AI root-cause diagnosis belong to Stage 6+.
- Automated `pytest` persistence runs against an isolated temporary SQLite DB via `dependency_overrides[get_db]`; PostgreSQL DDL is provided in `infrastructure/postgres/init/001..005*.sql`.
