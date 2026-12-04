-- Stage 4: PostgreSQL schema for real-time monitoring metrics, health checks, and alerts.

CREATE TABLE IF NOT EXISTS monitoring_metrics (
    metric_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    cpu_percent DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    memory_usage_bytes BIGINT NOT NULL DEFAULT 0,
    memory_limit_bytes BIGINT NOT NULL DEFAULT 0,
    memory_percent DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    network_rx_bytes BIGINT NOT NULL DEFAULT 0,
    network_tx_bytes BIGINT NOT NULL DEFAULT 0,
    uptime_seconds INTEGER NOT NULL DEFAULT 0,
    restart_count INTEGER NOT NULL DEFAULT 0,
    container_status VARCHAR(32) NOT NULL,
    exit_code INTEGER,
    health_classification VARCHAR(16) NOT NULL DEFAULT 'UNKNOWN',
    health_check_result VARCHAR(64) NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_monitoring_metrics_application_id
    ON monitoring_metrics (application_id);
CREATE INDEX IF NOT EXISTS ix_monitoring_metrics_dep_time
    ON monitoring_metrics (deployment_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS ix_monitoring_metrics_recorded_at
    ON monitoring_metrics (recorded_at);

CREATE TABLE IF NOT EXISTS health_checks (
    check_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    container_status VARCHAR(32) NOT NULL,
    docker_health_status VARCHAR(32),
    http_status_code INTEGER,
    http_response_ms DOUBLE PRECISION,
    health_classification VARCHAR(16) NOT NULL DEFAULT 'UNKNOWN',
    health_check_result VARCHAR(64) NOT NULL,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    details TEXT,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_health_checks_application_id
    ON health_checks (application_id);
CREATE INDEX IF NOT EXISTS ix_health_checks_dep_time
    ON health_checks (deployment_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS ix_health_checks_checked_at
    ON health_checks (checked_at);

CREATE TABLE IF NOT EXISTS alerts (
    alert_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    alert_type VARCHAR(64) NOT NULL,
    severity VARCHAR(16) NOT NULL,
    description TEXT NOT NULL,
    acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
    acknowledged_at TIMESTAMPTZ,
    resolved BOOLEAN NOT NULL DEFAULT FALSE,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_alerts_application_id
    ON alerts (application_id);
CREATE INDEX IF NOT EXISTS ix_alerts_dep_type_resolved
    ON alerts (deployment_id, alert_type, resolved);
