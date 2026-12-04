import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { inspectWorkspaceFiles } from '../server/inspector.js';
import { makeUuid } from '../server/security.js';

async function startTestServer(options = {}) {
  const ctx = createApp({ seed: true, ...options });
  const server = http.createServer(ctx.app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    ...ctx,
    server,
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function reqJson(baseUrl, path, { method = 'GET', body, headers = {} } = {}) {
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: resp.status, json, headers: resp.headers };
}

test('health endpoint, security headers, and JSON 404 for unknown API routes', async () => {
  const srv = await startTestServer({ settings: { monitoringApiToken: '' } });
  try {
    const health = await reqJson(srv.baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'healthy');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'SAMEORIGIN');

    const missing = await reqJson(srv.baseUrl, '/api/does-not-exist');
    assert.equal(missing.status, 404);
    assert.ok(missing.json.detail);
  } finally {
    await srv.close();
  }
});

test('repository URL and branch validation blocks SSRF, HTTP, and traversal attacks', async () => {
  const srv = await startTestServer({ settings: { monitoringApiToken: '' } });
  try {
    const badUrls = [
      'http://github.com/expressjs/express',
      'https://127.0.0.1/admin/repo',
      'https://169.254.169.254/latest/meta-data',
      'https://gitlab.com/org/repo',
      'https://github.com/../../etc/passwd',
      'ssh://git@github.com/expressjs/express.git',
    ];
    for (const url of badUrls) {
      const r = await reqJson(srv.baseUrl, '/api/applications/validate', {
        method: 'POST',
        body: { repository_url: url },
      });
      assert.equal(r.status, 400, `Expected 400 for unsafe URL: ${url}`);
    }

    const badBranch = await reqJson(srv.baseUrl, '/api/applications/validate', {
      method: 'POST',
      body: { repository_url: 'https://github.com/expressjs/express', branch_name: 'main; rm -rf /' },
    });
    assert.equal(badBranch.status, 400);
  } finally {
    await srv.close();
  }
});

test('non-root Node.js Dockerfile prepares /app and /app/node_modules ownership before USER 1000:1000', () => {
  const files = new Map([
    [
      'package.json',
      JSON.stringify({
        name: 'sample-node-app',
        scripts: { build: 'vite build', start: 'node server.js' },
        dependencies: { express: '^4.21.0' },
      }),
    ],
    ['package-lock.json', '{}'],
  ]);

  const result = inspectWorkspaceFiles('00000000-0000-0000-0000-000000000001', files);
  assert.equal(result.supported, true);
  assert.equal(result.detected_framework, 'nodejs');
  assert.equal(result.package_manager, 'npm');

  const df = result.generated_dockerfile;
  assert.ok(df, 'Expected generated_dockerfile to be returned');
  const chownIdx = df.indexOf('chown -R 1000:1000 /app');
  const userIdx = df.indexOf('USER 1000:1000');
  const runNpmIdx = df.indexOf('RUN npm ci');
  assert.ok(chownIdx !== -1, 'Expected chown -R 1000:1000 /app');
  assert.ok(df.includes('mkdir -p /app /app/node_modules'), 'Expected pre-created /app/node_modules');
  assert.ok(userIdx !== -1 && chownIdx < userIdx, 'chown must precede USER 1000:1000');
  assert.ok(runNpmIdx !== -1 && userIdx < runNpmIdx, 'USER 1000:1000 must precede npm ci');
});

test('application registration, duplicate 409, inspection, build logs, and deployment lifecycle', async () => {
  const srv = await startTestServer({ settings: { monitoringApiToken: '' } });
  try {
    const appId = makeUuid();
    srv.store.workspaces.set(
      appId,
      new Map([
        [
          'package.json',
          JSON.stringify({
            name: 'test-service',
            scripts: { build: 'echo built', start: 'node index.js' },
            dependencies: { express: '^4.19.2' },
          }),
        ],
        ['package-lock.json', '{}'],
      ])
    );

    const reg = await reqJson(srv.baseUrl, '/api/applications', {
      method: 'POST',
      body: {
        application_id: appId,
        application_name: 'test-service',
        repository_url: 'https://github.com/acme/test-service',
        branch_name: 'main',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.status, 'READY');

    // Duplicate registration rejected with 409
    const dup = await reqJson(srv.baseUrl, '/api/applications', {
      method: 'POST',
      body: {
        application_id: appId,
        application_name: 'test-service',
        repository_url: 'https://github.com/acme/test-service',
        branch_name: 'main',
      },
    });
    assert.equal(dup.status, 409);

    // Build 1 and Build 2 (for rollback later)
    const b1 = await reqJson(srv.baseUrl, `/api/applications/${appId}/build`, { method: 'POST' });
    assert.equal(b1.status, 201);
    assert.equal(b1.json.build_status, 'SUCCESS');
    assert.ok(Array.isArray(b1.json.build_logs) && b1.json.build_logs.length > 0);
    assert.ok(b1.json.generated_dockerfile.includes('USER 1000:1000'));

    const b2 = await reqJson(srv.baseUrl, `/api/applications/${appId}/build`, { method: 'POST' });
    assert.equal(b2.status, 201);

    // Deploy v1 then verify duplicate active deployment returns 409
    const dep = await reqJson(srv.baseUrl, `/api/applications/${appId}/deploy`, {
      method: 'POST',
      body: { build_id: b1.json.build_id },
    });
    assert.equal(dep.status, 201);
    assert.equal(dep.json.deployment_status, 'RUNNING');
    const depId = dep.json.deployment_id;

    const dupDep = await reqJson(srv.baseUrl, `/api/applications/${appId}/deploy`, {
      method: 'POST',
      body: { build_id: b2.json.build_id },
    });
    assert.equal(dupDep.status, 409);

    // Proxy gateway reachable while running
    const proxyRunning = await fetch(`${srv.baseUrl}/apps/${depId}`);
    assert.equal(proxyRunning.status, 200);

    // Logs readable
    const logs = await reqJson(srv.baseUrl, `/api/deployments/${depId}/logs`);
    assert.equal(logs.status, 200);
    assert.ok(logs.json.lines.length >= 3);

    // Stop -> proxy returns 503 -> Restart -> proxy returns 200 -> Delete
    const stopRes = await reqJson(srv.baseUrl, `/api/deployments/${depId}/stop`, { method: 'POST' });
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.json.deployment_status, 'STOPPED');

    const proxyStopped = await fetch(`${srv.baseUrl}/apps/${depId}`);
    assert.equal(proxyStopped.status, 503);

    const restartRes = await reqJson(srv.baseUrl, `/api/deployments/${depId}/restart`, {
      method: 'POST',
    });
    assert.equal(restartRes.status, 200);
    assert.equal(restartRes.json.deployment_status, 'RUNNING');

    const delRes = await reqJson(srv.baseUrl, `/api/deployments/${depId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);
  } finally {
    await srv.close();
  }
});

test('monitoring auth enforcement (401/200) and rate limiting (429)', async () => {
  const srv = await startTestServer({
    settings: { monitoringApiToken: 'super-secret-token', rateLimitPerMinute: 4 },
  });
  try {
    const unauth = await reqJson(srv.baseUrl, '/api/monitoring/overview');
    assert.equal(unauth.status, 401);

    const wrong = await reqJson(srv.baseUrl, '/api/monitoring/overview', {
      headers: { 'X-Monitoring-Token': 'wrong-token' },
    });
    assert.equal(wrong.status, 401);

    for (let i = 0; i < 4; i += 1) {
      const ok = await reqJson(srv.baseUrl, '/api/monitoring/overview', {
        headers: { 'X-Monitoring-Token': 'super-secret-token' },
      });
      assert.equal(ok.status, 200);
    }

    const limited = await reqJson(srv.baseUrl, '/api/monitoring/overview', {
      headers: { 'X-Monitoring-Token': 'super-secret-token' },
    });
    assert.equal(limited.status, 429);
  } finally {
    await srv.close();
  }
});

test('self-healing policy cooldown/retry limits, incident intelligence, and safe rollback flow', async () => {
  const srv = await startTestServer({ settings: { monitoringApiToken: 'tok-123' } });
  const authHeaders = { 'X-Monitoring-Token': 'tok-123' };
  try {
    const apps = await reqJson(srv.baseUrl, '/api/applications');
    const seededApp = apps.json.items[0];
    const deps = await reqJson(srv.baseUrl, `/api/applications/${seededApp.id}/deployments`);
    const depId = deps.json.items[0].deployment_id;

    // 1. Simulate container crash -> creates CRITICAL incident
    const fault = await reqJson(srv.baseUrl, `/api/deployments/${depId}/simulate-fault`, {
      method: 'POST',
      body: { fault_type: 'CRASH_CONTAINER' },
    });
    assert.equal(fault.status, 200);
    assert.equal(fault.json.deployment.deployment_status, 'FAILED');
    assert.ok(fault.json.incident);
    const incidentId = fault.json.incident.incident_id;

    // 2. Analyze incident (rule-based fallback works cleanly without external keys)
    const analysis = await reqJson(srv.baseUrl, `/api/incidents/${incidentId}/analyze`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(analysis.status, 201);
    assert.ok(analysis.json.possible_causes.length > 0);
    assert.ok(analysis.json.recommended_actions.length > 0);

    // 3. Configure self-healing policy (max_retries=1) and trigger manual recovery
    const polUpdate = await reqJson(srv.baseUrl, `/api/self-healing/policies/${depId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: { max_retries: 1, cooldown_seconds: 60 },
    });
    assert.equal(polUpdate.status, 200);

    const recOk = await reqJson(srv.baseUrl, `/api/self-healing/deployments/${depId}/recover`, {
      method: 'POST',
      headers: authHeaders,
      body: { action: 'RESTART_CONTAINER', reason: 'Recover from test crash' },
    });
    assert.equal(recOk.status, 201);
    assert.equal(recOk.json.status, 'RECOVERED');

    // Second immediate attempt blocked (retry limit / cooldown -> 409)
    const recBlocked = await reqJson(srv.baseUrl, `/api/self-healing/deployments/${depId}/recover`, {
      method: 'POST',
      headers: authHeaders,
      body: { action: 'RESTART_CONTAINER', reason: 'Duplicate retry' },
    });
    assert.equal(recBlocked.status, 409);

    // Incident should now be automatically resolved
    const incAfter = await reqJson(srv.baseUrl, `/api/incidents/${incidentId}`, {
      headers: authHeaders,
    });
    assert.equal(incAfter.json.status, 'RESOLVED');

    // 4. Rollback preview & execution to seeded v1
    const preview = await reqJson(srv.baseUrl, `/api/rollback/deployments/${depId}/preview`, {
      method: 'POST',
      headers: authHeaders,
      body: {},
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.json.eligible, true);
    assert.equal(preview.json.target_version.version_number, 1);

    const exec = await reqJson(srv.baseUrl, `/api/rollback/deployments/${depId}/execute`, {
      method: 'POST',
      headers: authHeaders,
      body: {
        target_version_id: preview.json.target_version.version_id,
        reason: 'Automated test rollback verification',
      },
    });
    assert.equal(exec.status, 201);
    assert.equal(exec.json.status, 'ROLLED_BACK');
    assert.equal(exec.json.verification_result, 'HEALTHY');
  } finally {
    await srv.close();
  }
});

test('AI Auto-Fix detects EACCES /app/node_modules failure, validates on isolated Git branch, requires approval, and records incident history', async () => {
  const srv = await startTestServer({
    settings: { monitoringApiToken: 'autofix-secret', geminiApiKey: '' },
  });
  const authHeaders = { 'X-Monitoring-Token': 'autofix-secret' };

  try {
    // 1. Auth guard on /api/auto-fix/*
    const unauth = await reqJson(srv.baseUrl, '/api/auto-fix/sessions');
    assert.equal(unauth.status, 401);

    const apps = await reqJson(srv.baseUrl, '/api/applications');
    const appId = apps.json.items[0].id;
    const originalWorkspaceDockerfile = srv.store.workspaces.get(appId).get('Dockerfile');

    // 2. Simulate primary test case: EACCES: permission denied, mkdir '/app/node_modules'
    const sim = await reqJson(srv.baseUrl, `/api/applications/${appId}/simulate-build-failure`, {
      method: 'POST',
      body: { scenario: 'EACCES_NODE_MODULES' },
    });
    assert.equal(sim.status, 201);
    assert.equal(sim.json.build.build_status, 'FAILED');
    assert.ok(
      sim.json.build.build_logs.some((l) => l.includes("EACCES: permission denied, mkdir '/app/node_modules'"))
    );
    assert.ok(
      sim.json.build.build_logs.some((l) => l.includes('npm ci --ignore-scripts --no-audit --no-fund'))
    );
    const failedBuildId = sim.json.build.build_id;
    const linkedIncidentId = sim.json.incident.incident_id;

    // 3. Analyze failure in isolated temp Git branch (must NOT modify active workspace before approval)
    const analyze = await reqJson(srv.baseUrl, '/api/auto-fix/analyze', {
      method: 'POST',
      headers: authHeaders,
      body: { build_id: failedBuildId, incident_id: linkedIncidentId },
    });
    assert.equal(analyze.status, 201);
    const session = analyze.json.session;

    assert.equal(session.status, 'AWAITING_APPROVAL');
    assert.equal(session.error_category, 'PERMISSION_ERROR');
    assert.ok(session.failure_stage.includes('Step 5/6'));
    assert.ok(session.error_message.includes('EACCES'));
    assert.ok(session.root_cause.includes('USER 1000:1000'));
    assert.ok(session.affected_files.includes('Dockerfile'));
    assert.ok(session.recommended_fix.length > 10);
    assert.ok(session.confidence_score >= 0.9);
    assert.equal(session.git_branch_verified, true);
    assert.ok(session.isolated_branch.startsWith('autofix/'));
    assert.equal(session.validation_summary.all_passed, true);
    assert.equal(session.user_approved, false);

    // Proposed Dockerfile patch fixes ownership BEFORE switching to non-root USER 1000:1000
    const dfPatch = session.patches.find((p) => p.file_path === 'Dockerfile');
    assert.ok(dfPatch, 'Expected Dockerfile patch');
    assert.ok(Array.isArray(dfPatch.diff_lines) && dfPatch.diff_lines.length > 0);
    assert.ok(dfPatch.patched_content.includes('mkdir -p /app /app/node_modules'));
    assert.ok(dfPatch.patched_content.includes('chown -R 1000:1000 /app'));
    assert.ok(dfPatch.patched_content.includes('USER 1000:1000'));
    assert.ok(
      dfPatch.patched_content.indexOf('chown -R 1000:1000 /app') <
        dfPatch.patched_content.indexOf('USER 1000:1000')
    );

    // Main workspace MUST remain untouched prior to user approval
    assert.equal(srv.store.workspaces.get(appId).get('Dockerfile'), originalWorkspaceDockerfile);

    // Incident repair history records awaiting-approval attempt
    assert.ok(Array.isArray(analyze.json.incident.repair_attempts));
    assert.equal(analyze.json.incident.repair_attempts.length, 1);
    assert.equal(analyze.json.incident.repair_attempts[0].session_id, session.session_id);

    // 4. Approve patch -> merges into workspace, triggers clean rebuild, resolves incident
    const approve = await reqJson(srv.baseUrl, `/api/auto-fix/sessions/${session.session_id}/approve`, {
      method: 'POST',
      headers: authHeaders,
      body: { trigger_rebuild: true },
    });
    assert.equal(approve.status, 200);
    assert.equal(approve.json.session.status, 'APPROVED_APPLIED');
    assert.equal(approve.json.session.user_approved, true);
    assert.ok(approve.json.rebuild);
    assert.equal(approve.json.rebuild.build_status, 'SUCCESS');
    assert.equal(srv.store.workspaces.get(appId).get('Dockerfile'), dfPatch.patched_content);
    assert.equal(approve.json.incident.status, 'RESOLVED');
  } finally {
    await srv.close();
  }
});

test('AI Auto-Fix discards patches on failed security/validation checks, supports rejection, and blocks traversal paths', async () => {
  const srv = await startTestServer({
    settings: { monitoringApiToken: 'autofix-sec', geminiApiKey: '' },
  });
  const authHeaders = { 'X-Monitoring-Token': 'autofix-sec' };

  try {
    const apps = await reqJson(srv.baseUrl, '/api/applications');
    const appId = apps.json.items[0].id;
    const originalPkg = srv.store.workspaces.get(appId).get('package.json');

    // 1. Insecure USER root patch must fail validation & be discarded without modifying workspace
    const badRoot = await reqJson(srv.baseUrl, '/api/auto-fix/analyze', {
      method: 'POST',
      headers: authHeaders,
      body: {
        application_id: appId,
        scenario: 'EACCES_NODE_MODULES',
        custom_patches: [
          {
            file_path: 'Dockerfile',
            patched_content: 'FROM node:20-alpine\nWORKDIR /app\nUSER root\nRUN npm ci\nCMD ["npm","start"]',
          },
        ],
      },
    });
    assert.equal(badRoot.status, 201);
    assert.equal(badRoot.json.session.status, 'VALIDATION_FAILED');
    assert.equal(badRoot.json.session.validation_summary.all_passed, false);
    assert.ok(badRoot.json.session.discarded_reason);

    // Approving a failed validation session must be blocked with 409
    const blockedApprove = await reqJson(
      srv.baseUrl,
      `/api/auto-fix/sessions/${badRoot.json.session.session_id}/approve`,
      { method: 'POST', headers: authHeaders, body: {} }
    );
    assert.equal(blockedApprove.status, 409);

    // 2. Simulated validation failure also discards patch
    const simFail = await reqJson(srv.baseUrl, '/api/auto-fix/analyze', {
      method: 'POST',
      headers: authHeaders,
      body: {
        application_id: appId,
        scenario: 'EACCES_NODE_MODULES',
        simulate_validation_failure: true,
      },
    });
    assert.equal(simFail.status, 201);
    assert.equal(simFail.json.session.status, 'VALIDATION_FAILED');

    // 3. Operator rejection preserves source and updates incident repair history
    const validPending = await reqJson(srv.baseUrl, '/api/auto-fix/analyze', {
      method: 'POST',
      headers: authHeaders,
      body: {
        application_id: appId,
        scenario: 'NPM_DEPENDENCY_ERROR',
      },
    });
    assert.equal(validPending.status, 201);
    assert.equal(validPending.json.session.status, 'AWAITING_APPROVAL');

    const rejectRes = await reqJson(
      srv.baseUrl,
      `/api/auto-fix/sessions/${validPending.json.session.session_id}/reject`,
      {
        method: 'POST',
        headers: authHeaders,
        body: { reason: 'Operator chose manual dependency lockfile bump.' },
      }
    );
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.json.session.status, 'REJECTED');
    assert.equal(srv.store.workspaces.get(appId).get('package.json'), originalPkg);

    // 4. Path traversal & unauthorized file targets rejected with 400
    for (const unsafePath of ['../etc/passwd', '/etc/shadow', '.git/config', 'secrets.env']) {
      const badPathRes = await reqJson(srv.baseUrl, '/api/auto-fix/analyze', {
        method: 'POST',
        headers: authHeaders,
        body: {
          application_id: appId,
          scenario: 'EACCES_NODE_MODULES',
          custom_patches: [{ file_path: unsafePath, patched_content: 'invalid' }],
        },
      });
      assert.equal(badPathRes.status, 400, `Expected 400 for unsafe patch path: ${unsafePath}`);
    }
  } finally {
    await srv.close();
  }
});
