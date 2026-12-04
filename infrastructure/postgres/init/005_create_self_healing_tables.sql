-- Stage 5: PostgreSQL schema for automated self-healing policies and recovery audit events.

CREATE TABLE IF NOT EXISTS recovery_policies (
    id VARCHAR(36) PRIMARY KEY,
    deployment_id VARCHAR(36) NOT NULL UNIQUE REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    auto_recovery_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    permitted_actions VARCHAR(255) NOT NULL DEFAULT 'RESTART_CONTAINER,VERIFY_HEALTH',
    max_retries INTEGER NOT NULL DEFAULT 3,
    retry_count INTEGER NOT NULL DEFAULT 0,
    cooldown_seconds INTEGER NOT NULL DEFAULT 60,
    verification_timeout_seconds INTEGER NOT NULL DEFAULT 15,
    last_recovery_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_recovery_policies_deployment_id
    ON recovery_policies (deployment_id);
CREATE INDEX IF NOT EXISTS ix_recovery_policies_enabled
    ON recovery_policies (enabled, auto_recovery_enabled);

CREATE TABLE IF NOT EXISTS recovery_events (
    id VARCHAR(36) PRIMARY KEY,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    alert_id VARCHAR(36) REFERENCES alerts(alert_id) ON DELETE SET NULL,
    recovery_action VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    trigger_mode VARCHAR(16) NOT NULL DEFAULT 'AUTO',
    failure_reason TEXT NOT NULL,
    attempt_number INTEGER NOT NULL DEFAULT 1,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    verification_result VARCHAR(64),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_recovery_events_deployment_id
    ON recovery_events (deployment_id);
CREATE INDEX IF NOT EXISTS ix_recovery_events_alert_id
    ON recovery_events (alert_id);
CREATE INDEX IF NOT EXISTS ix_recovery_events_dep_created
    ON recovery_events (deployment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_recovery_events_status
    ON recovery_events (status);
