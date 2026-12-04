-- Stage 2: PostgreSQL schema for automated application build records.

CREATE TABLE IF NOT EXISTS builds (
    build_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    detected_framework VARCHAR(64),
    package_manager VARCHAR(64),
    build_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    build_started_at TIMESTAMPTZ,
    build_completed_at TIMESTAMPTZ,
    build_error_summary TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_builds_application_id
    ON builds (application_id);
