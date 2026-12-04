import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();

test('all 12 required frontend UI sections and components exist and are wired', () => {
  const requiredFiles = [
    'frontend/src/App.jsx',
    'frontend/src/components/Sidebar.jsx',
    'frontend/src/components/ConfirmModal.jsx',
    'frontend/src/components/ToastContainer.jsx',
    'frontend/src/components/ApplicationBuildPanel.jsx',
    'frontend/src/components/ApplicationDeployPanel.jsx',
    'frontend/src/components/ApplicationDetailsModal.jsx',
    'frontend/src/pages/DashboardPage.jsx',
    'frontend/src/pages/ApplicationsPage.jsx',
    'frontend/src/pages/DeploymentsPage.jsx',
    'frontend/src/pages/MonitoringPage.jsx',
    'frontend/src/pages/SelfHealingPage.jsx',
    'frontend/src/pages/IncidentsPage.jsx',
    'frontend/src/pages/RollbackPage.jsx',
    'frontend/src/pages/AiAutoFixPage.jsx',
    'frontend/src/pages/SettingsPage.jsx',
  ];

  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing frontend module: ${rel}`);
  }

  const appSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/App.jsx'), 'utf8');
  for (const key of [
    'dashboard',
    'applications',
    'deployments',
    'monitoring',
    'self-healing',
    'incidents',
    'rollback',
    'auto-fix',
    'settings',
  ]) {
    assert.ok(appSrc.includes(key), `App.jsx missing route key: ${key}`);
  }

  const sidebarSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/components/Sidebar.jsx'), 'utf8');
  for (const label of [
    'Dashboard',
    'Applications',
    'Deployments',
    'Monitoring',
    'Self-Healing',
    'Incidents',
    'Rollback',
    'AI Auto-Fix',
    'Settings',
  ]) {
    assert.ok(sidebarSrc.includes(label), `Sidebar.jsx missing nav item: ${label}`);
  }
});

test('PostgreSQL init schemas cover all tables from 001 through 007', () => {
  const initDir = path.join(ROOT, 'infrastructure/postgres/init');
  const expected = [
    '001_create_applications_table.sql',
    '002_create_builds_table.sql',
    '003_create_deployments_table.sql',
    '004_create_monitoring_tables.sql',
    '005_create_self_healing_tables.sql',
    '006_create_incidents_and_rollback_tables.sql',
    '007_create_autofix_tables.sql',
  ];
  for (const sqlFile of expected) {
    assert.ok(fs.existsSync(path.join(initDir, sqlFile)), `Missing SQL schema: ${sqlFile}`);
  }

  const sql006 = fs.readFileSync(
    path.join(initDir, '006_create_incidents_and_rollback_tables.sql'),
    'utf8'
  );
  for (const tbl of [
    'incidents',
    'incident_analyses',
    'deployment_versions',
    'rollback_policies',
    'rollback_events',
  ]) {
    assert.ok(sql006.includes(tbl), `006 SQL missing table ${tbl}`);
  }

  const sql007 = fs.readFileSync(path.join(initDir, '007_create_autofix_tables.sql'), 'utf8');
  assert.ok(sql007.includes('autofix_sessions'), '007 SQL missing autofix_sessions table');
});

test('Docker templates enforce non-root USER 1000:1000 with pre-chowned /app directory', () => {
  const nodeTpl = fs.readFileSync(
    path.join(ROOT, 'infrastructure/docker/Dockerfile.nodejs.template'),
    'utf8'
  );
  const chownPos = nodeTpl.indexOf('&& chown -R 1000:1000 /app');
  const userPos = nodeTpl.indexOf('\nUSER 1000:1000');
  const npmPos = nodeTpl.indexOf('\nRUN npm ci');
  assert.ok(chownPos !== -1 && userPos !== -1 && npmPos !== -1);
  assert.ok(chownPos < userPos && userPos < npmPos);

  const pyTpl = fs.readFileSync(
    path.join(ROOT, 'infrastructure/docker/Dockerfile.python.template'),
    'utf8'
  );
  assert.ok(pyTpl.includes('USER 1000:1000'));
  assert.ok(pyTpl.includes('chown -R 1000:1000 /app'));
});
