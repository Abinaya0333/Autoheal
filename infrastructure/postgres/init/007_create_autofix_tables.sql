-- Stage 8: PostgreSQL schema for AI Auto-Fix Repair Sessions & Validation Checks.

CREATE TABLE IF NOT EXISTS autofix_sessions (
    session_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) REFERENCES applications(id) ON DELETE CASCADE,
    build_id VARCHAR(36) REFERENCES builds(build_id) ON DELETE SET NULL,
    deployment_id VARCHAR(36) REFERENCES deployments(deployment_id) ON DELETE SET NULL,
    incident_id VARCHAR(36) REFERENCES incidents(incident_id) ON DELETE SET NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'ANALYZING',
    ai_model VARCHAR(128) NOT NULL,
    analyzer_mode VARCHAR(64) NOT NULL,
    failure_stage VARCHAR(128) NOT NULL,
    error_category VARCHAR(64) NOT NULL,
    error_message TEXT NOT NULL,
    root_cause TEXT NOT NULL,
    recommended_fix TEXT NOT NULL,
    affected_files JSONB NOT NULL DEFAULT '[]'::jsonb,
    confidence DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    isolated_branch VARCHAR(128) NOT NULL,
    patches JSONB NOT NULL DEFAULT '[]'::jsonb,
    validation_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    user_approved BOOLEAN NOT NULL DEFAULT FALSE,
    approved_at TIMESTAMPTZ,
    applied_at TIMESTAMPTZ,
    discarded_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_autofix_sessions_app_created
    ON autofix_sessions (application_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_autofix_sessions_status
    ON autofix_sessions (status);
