-- Stage 1: Initial PostgreSQL schema for registered AutoHealCloud applications.

CREATE TABLE IF NOT EXISTS applications (
    id VARCHAR(36) PRIMARY KEY,
    application_name VARCHAR(120) NOT NULL,
    repository_url VARCHAR(512) NOT NULL,
    repository_name VARCHAR(100) NOT NULL,
    repository_owner VARCHAR(100) NOT NULL,
    branch_name VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'READY',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_applications_repo_branch UNIQUE (repository_url, branch_name)
);

CREATE INDEX IF NOT EXISTS ix_applications_repository_url
    ON applications (repository_url);
