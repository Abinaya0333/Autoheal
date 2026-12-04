-- Stage 3: PostgreSQL schema for automated application deployments and runtime tracking.

ALTER TABLE builds
    ADD COLUMN IF NOT EXISTS image_tag VARCHAR(255);

CREATE TABLE IF NOT EXISTS deployments (
    deployment_id VARCHAR(36) PRIMARY KEY,
    application_id VARCHAR(36) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    build_id VARCHAR(36) NOT NULL REFERENCES builds(build_id) ON DELETE CASCADE,
    container_id VARCHAR(128),
    container_name VARCHAR(128),
    deployment_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    assigned_port INTEGER,
    application_url VARCHAR(512),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    stopped_at TIMESTAMPTZ,
    deployment_error_summary TEXT
);

CREATE INDEX IF NOT EXISTS ix_deployments_application_id
    ON deployments (application_id);

CREATE INDEX IF NOT EXISTS ix_deployments_build_id
    ON deployments (build_id);
