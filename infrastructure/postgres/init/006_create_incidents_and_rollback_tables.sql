-- Stage 6 & 7: PostgreSQL schema for Incident Intelligence, Deployment Versions, and Rollback Management.

CREATE TABLE IF NOT EXISTS incidents (
    incident_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    category VARCHAR(64) NOT NULL,
    severity VARCHAR(16) NOT NULL DEFAULT 'CRITICAL',
    status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    summary TEXT NOT NULL,
    resolution_notes TEXT,
    detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_incidents_deployment_status
    ON incidents (deployment_id, status);
CREATE INDEX IF NOT EXISTS ix_incidents_detected_at
    ON incidents (detected_at DESC);

CREATE TABLE IF NOT EXISTS incident_analyses (
    analysis_id VARCHAR(36) PRIMARY KEY,
    incident_id VARCHAR(36) NOT NULL UNIQUE REFERENCES incidents(incident_id) ON DELETE CASCADE,
    analyzer_mode VARCHAR(64) NOT NULL,
    confidence DOUBLE PRECISION NOT NULL DEFAULT 0.85,
    root_cause TEXT NOT NULL,
    possible_causes JSONB NOT NULL DEFAULT '[]'::jsonb,
    recommended_actions JSONB NOT NULL DEFAULT '[]'::jsonb,
    evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
    analyzed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deployment_versions (
    version_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    build_id VARCHAR(36) NOT NULL REFERENCES builds(build_id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    image_tag VARCHAR(255) NOT NULL,
    image_digest VARCHAR(128) NOT NULL,
    verified_healthy BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_deployment_versions_app_ver UNIQUE (application_id, version_number)
);

CREATE INDEX IF NOT EXISTS ix_deployment_versions_app_ver
    ON deployment_versions (application_id, version_number DESC);

CREATE TABLE IF NOT EXISTS rollback_policies (
    id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL UNIQUE REFERENCES applications(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    auto_rollback_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    require_verified_healthy BOOLEAN NOT NULL DEFAULT TRUE,
    max_rollback_depth INTEGER NOT NULL DEFAULT 5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rollback_events (
    rollback_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    deployment_id VARCHAR(36) NOT NULL REFERENCES deployments(deployment_id) ON DELETE CASCADE,
    from_version_number INTEGER,
    to_version_number INTEGER NOT NULL,
    target_image_tag VARCHAR(255) NOT NULL,
    target_image_digest VARCHAR(128) NOT NULL,
    status VARCHAR(32) NOT NULL,
    verification_result VARCHAR(64),
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ix_rollback_events_app_created
    ON rollback_events (application_id, created_at DESC);
