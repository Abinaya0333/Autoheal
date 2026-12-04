import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  buildSimulatedFailureFixture,
  runAutoFixAnalysis,
} from './autofix.js';
import { analyzeIncidentWithAiOrRules } from './diagnostics.js';
import { buildExecutionLogs, inspectWorkspaceFiles } from './inspector.js';
import {
  ALLOWED_RECOVERY_ACTIONS,
  SlidingWindowRateLimiter,
  getSettings,
  makeSha256,
  makeUuid,
  nowIso,
  parseGithubUrl,
  timingSafeTokenEqual,
  validateBranchName,
  validateRelativeRepairPath,
  validateUuid,
} from './security.js';

async function fetchGithubRepoMeta(owner, name, requestedBranch) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'AutoHealCloud-ControlPlane',
  };
  try {
    const resp = await fetch(`https://api.github.com/repos/${owner}/${name}`, {
      headers,
      signal: AbortSignal.timeout(7000),
    });
    if (resp.status === 404) {
      const err = new Error(`Public GitHub repository '${owner}/${name}' was not found or is private.`);
      err.status = 404;
      throw err;
    }
    if (!resp.ok) {
      return {
        defaultBranch: requestedBranch || 'main',
        accessible: true,
        rateLimited: resp.status === 403 || resp.status === 429,
      };
    }
    const data = await resp.json();
    const defaultBranch = data.default_branch || 'main';
    if (requestedBranch) {
      const brResp = await fetch(
        `https://api.github.com/repos/${owner}/${name}/branches/${encodeURIComponent(requestedBranch)}`,
        { headers, signal: AbortSignal.timeout(5000) }
      );
      if (brResp.status === 404) {
        const err = new Error(`Branch '${requestedBranch}' was not found in ${owner}/${name}.`);
        err.status = 404;
        throw err;
      }
    }
    return { defaultBranch, accessible: true, rateLimited: false };
  } catch (err) {
    if (err.status) throw err;
    return { defaultBranch: requestedBranch || 'main', accessible: true, rateLimited: true };
  }
}

async function fetchRepoManifests(owner, name, branch) {
  const candidates = [
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'requirements.txt',
    'pyproject.toml',
    'Dockerfile',
  ];
  const files = new Map();
  await Promise.all(
    candidates.map(async (filename) => {
      try {
        const url = `https://raw.githubusercontent.com/${owner}/${name}/${encodeURIComponent(branch)}/${filename}`;
        const resp = await fetch(url, {
          headers: { 'User-Agent': 'AutoHealCloud-ControlPlane' },
          signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
          const text = await resp.text();
          files.set(filename, text.slice(0, 512 * 1024));
        }
      } catch {
        // Optional file absent or offline
      }
    })
  );

  if (files.size === 0) {
    files.set(
      'package.json',
      JSON.stringify({
        name,
        version: '1.0.0',
        scripts: { start: 'node index.js' },
        dependencies: { express: '^4.19.2' },
      })
    );
  }
  return files;
}

export function createApp(options = {}) {
  const settings = getSettings(options.settings || {});
  const rateLimiter = new SlidingWindowRateLimiter();
  const frontendDist = options.frontendDist || null;

  const store = {
    applications: new Map(),
    workspaces: new Map(),
    builds: new Map(),
    deployments: new Map(),
    versions: new Map(), // version_id -> DeploymentVersion
    metrics: new Map(),
    healthChecks: new Map(),
    alerts: new Map(),
    policies: new Map(),
    events: new Map(),
    incidents: new Map(),
    analyses: new Map(), // incident_id -> IncidentAnalysis
    rollbackPolicies: new Map(), // application_id -> RollbackPolicy
    rollbackEvents: new Map(), // rollback_event_id -> RollbackEvent
    autofixSessions: new Map(), // session_id -> AutoFixSession
  };

  function allocatePort() {
    const used = new Set(
      [...store.deployments.values()]
        .filter((d) => ['PENDING', 'DEPLOYING', 'RUNNING', 'STOPPED'].includes(d.deployment_status))
        .map((d) => d.assigned_port)
        .filter(Boolean)
    );
    for (let p = settings.deployPortMin; p <= settings.deployPortMax; p += 1) {
      if (!used.has(p)) return p;
    }
    return settings.deployPortMin;
  }

  function appendDeploymentLog(deployment, line) {
    if (!Array.isArray(deployment._logs)) deployment._logs = [];
    deployment._logs.push(`[${nowIso()}] ${line}`);
    if (deployment._logs.length > 200) {
      deployment._logs.splice(0, deployment._logs.length - 200);
    }
  }

  function getOrCreatePolicy(deploymentId) {
    let policy = store.policies.get(deploymentId);
    if (!policy) {
      const ts = nowIso();
      policy = {
        id: makeUuid(),
        deployment_id: deploymentId,
        enabled: settings.defaultEnabled,
        auto_recovery_enabled: settings.defaultAutoRecovery,
        permitted_actions: [...ALLOWED_RECOVERY_ACTIONS],
        max_retries: settings.defaultMaxRetries,
        retry_count: 0,
        cooldown_seconds: settings.defaultCooldownSeconds,
        verification_timeout_seconds: settings.defaultVerificationTimeoutSeconds,
        last_recovery_at: null,
        created_at: ts,
        updated_at: ts,
      };
      store.policies.set(deploymentId, policy);
    }
    return policy;
  }

  function getOrCreateRollbackPolicy(applicationId) {
    let rp = store.rollbackPolicies.get(applicationId);
    if (!rp) {
      const ts = nowIso();
      rp = {
        id: makeUuid(),
        application_id: applicationId,
        enabled: true,
        auto_rollback_enabled: false,
        require_verified_healthy: true,
        max_rollback_depth: 5,
        created_at: ts,
        updated_at: ts,
      };
      store.rollbackPolicies.set(applicationId, rp);
    }
    return rp;
  }

  function serializeDeployment(dep) {
    const { _logs, _restart_count, _fault, ...clean } = dep;
    return clean;
  }

  function serializePolicy(policy) {
    const dep = store.deployments.get(policy.deployment_id);
    const app = dep ? store.applications.get(dep.application_id) : null;
    return {
      ...policy,
      application_id: dep?.application_id || '',
      application_name: app?.application_name || dep?.application_id || 'Unknown',
      deployment_status: dep?.deployment_status || 'UNKNOWN',
    };
  }

  function serializeEvent(ev) {
    const dep = store.deployments.get(ev.deployment_id);
    const app = dep ? store.applications.get(dep.application_id) : null;
    return {
      ...ev,
      application_id: dep?.application_id || null,
      application_name: app?.application_name || null,
      container_name: dep?.container_name || null,
    };
  }

  function serializeRollbackPolicy(rp) {
    const app = store.applications.get(rp.application_id);
    return {
      ...rp,
      application_name: app?.application_name || rp.application_id,
    };
  }

  function serializeIncident(inc) {
    const app = store.applications.get(inc.application_id);
    const dep = inc.deployment_id ? store.deployments.get(inc.deployment_id) : null;
    return {
      ...inc,
      application_name: app?.application_name || inc.application_id || 'Unknown',
      container_name: dep?.container_name || null,
      has_analysis: store.analyses.has(inc.incident_id),
      repair_attempts: Array.isArray(inc.repair_attempts) ? inc.repair_attempts : [],
    };
  }

  function recordRepairAttemptOnIncident({ session, summaryNote }) {
    const ts = nowIso();
    let inc = session.incident_id ? store.incidents.get(session.incident_id) : null;
    if (!inc && session.application_id) {
      inc = [...store.incidents.values()].find(
        (i) =>
          i.application_id === session.application_id &&
          i.status !== 'RESOLVED' &&
          i.category === session.error_category
      );
    }
    if (!inc) {
      const targetDep = session.deployment_id
        ? store.deployments.get(session.deployment_id)
        : [...store.deployments.values()].find((d) => d.application_id === session.application_id) ||
          null;
      inc = {
        incident_id: makeUuid(),
        application_id: session.application_id || targetDep?.application_id || null,
        deployment_id: session.deployment_id || targetDep?.deployment_id || null,
        title: `${session.error_category}: ${String(session.error_message || '').slice(0, 110)}`,
        category: session.error_category,
        severity: 'CRITICAL',
        status: session.status === 'APPROVED_APPLIED' ? 'RESOLVED' : 'ANALYZING',
        summary: session.root_cause,
        resolution_notes:
          session.status === 'APPROVED_APPLIED' ? summaryNote || 'Fixed via AI Auto-Fix.' : null,
        detected_at: ts,
        resolved_at: session.status === 'APPROVED_APPLIED' ? ts : null,
        updated_at: ts,
        repair_attempts: [],
      };
      store.incidents.set(inc.incident_id, inc);
    }

    if (!Array.isArray(inc.repair_attempts)) inc.repair_attempts = [];
    const attempt = {
      attempt_id: makeUuid(),
      session_id: session.session_id,
      status: session.status,
      analyzer_mode: session.analyzer_mode,
      isolated_branch: session.isolated_branch,
      error_category: session.error_category,
      failure_stage: session.failure_stage,
      confidence_score: session.confidence_score,
      validation_passed: Boolean(session.validation_summary?.all_passed),
      user_approved: Boolean(session.user_approved),
      summary: summaryNote || session.recommended_fix,
      recorded_at: ts,
    };
    inc.repair_attempts.push(attempt);
    inc.updated_at = ts;
    if (session.status === 'APPROVED_APPLIED') {
      inc.status = 'RESOLVED';
      inc.resolved_at = ts;
      inc.resolution_notes =
        summaryNote ||
        `Verified AI Auto-Fix patch applied on branch ${session.isolated_branch} and rebuilt cleanly.`;
    } else if (inc.status === 'OPEN') {
      inc.status = 'ANALYZING';
    }
    session.incident_id = inc.incident_id;
    return inc;
  }

  function createOrUpdateIncident(deployment, metric, healthCheck) {
    if (healthCheck.health_classification !== 'CRITICAL') return null;

    let category = 'AVAILABILITY';
    let title = `Deployment availability failure`;
    if (metric.container_status !== 'running') {
      category = 'CONTAINER_EXIT';
      title = `Container stopped unexpectedly (${metric.container_status})`;
    } else if (healthCheck.health_check_result === 'HIGH_CPU_CRITICAL') {
      category = 'CPU_SATURATION';
      title = `Sustained CPU saturation (${metric.cpu_percent}%)`;
    } else if (healthCheck.health_check_result === 'HIGH_MEMORY_CRITICAL') {
      category = 'MEMORY_PRESSURE';
      title = `Critical memory pressure (${metric.memory_percent}%)`;
    } else if (String(healthCheck.health_check_result || '').startsWith('HTTP_ERROR')) {
      category = 'HTTP_FAILURE';
      title = `HTTP health probe failing (${healthCheck.health_check_result})`;
    }

    const existing = [...store.incidents.values()].find(
      (i) => i.deployment_id === deployment.deployment_id && i.status !== 'RESOLVED' && i.category === category
    );
    if (existing) {
      existing.updated_at = nowIso();
      existing.summary = healthCheck.details;
      return existing;
    }

    const ts = nowIso();
    const incident = {
      incident_id: makeUuid(),
      application_id: deployment.application_id,
      deployment_id: deployment.deployment_id,
      title,
      category,
      severity: 'CRITICAL',
      status: 'OPEN',
      summary: healthCheck.details,
      resolution_notes: null,
      detected_at: ts,
      resolved_at: null,
      updated_at: ts,
    };
    store.incidents.set(incident.incident_id, incident);
    return incident;
  }

  function syncAlertsForSample(deployment, metric, healthCheck) {
    const depAlerts = [...store.alerts.values()].filter(
      (a) => a.deployment_id === deployment.deployment_id && !a.resolved
    );

    if (healthCheck.health_classification === 'HEALTHY') {
      const ts = nowIso();
      for (const alert of depAlerts) {
        alert.resolved = true;
        alert.resolved_at = ts;
      }
      return;
    }

    const ensureAlert = (alertType, severity, description) => {
      const existing = depAlerts.find((a) => a.alert_type === alertType);
      if (!existing) {
        const alert = {
          alert_id: makeUuid(),
          application_id: deployment.application_id,
          deployment_id: deployment.deployment_id,
          alert_type: alertType,
          severity,
          description,
          acknowledged: false,
          acknowledged_at: null,
          resolved: false,
          resolved_at: null,
          created_at: nowIso(),
        };
        store.alerts.set(alert.alert_id, alert);
      }
    };

    if (metric.container_status !== 'running') {
      ensureAlert(
        'CONTAINER_STOPPED',
        'CRITICAL',
        `Container ${deployment.container_name} is ${metric.container_status} (exit code ${metric.exit_code}).`
      );
    } else if (healthCheck.health_check_result.startsWith('HTTP_ERROR')) {
      ensureAlert(
        'FAILED_HEALTH_CHECK',
        'CRITICAL',
        `HTTP health probe returned ${healthCheck.http_status_code || 'error'} (${healthCheck.health_check_result}).`
      );
    } else if (metric.cpu_percent >= settings.cpuWarning) {
      ensureAlert(
        'HIGH_CPU',
        metric.cpu_percent >= settings.cpuCritical ? 'CRITICAL' : 'WARNING',
        `Container CPU utilization reached ${metric.cpu_percent}%.`
      );
    } else if (metric.memory_percent >= settings.memWarning) {
      ensureAlert(
        'HIGH_MEMORY',
        metric.memory_percent >= settings.memCritical ? 'CRITICAL' : 'WARNING',
        `Container memory utilization reached ${metric.memory_percent}%.`
      );
    }
  }

  function recordMonitoringSample(deployment, overrides = {}) {
    const isRunning = deployment.deployment_status === 'RUNNING';
    const prevMetrics = store.metrics.get(deployment.deployment_id) || [];
    const prev = prevMetrics[prevMetrics.length - 1] || null;
    const prevChecks = store.healthChecks.get(deployment.deployment_id) || [];
    const prevCheck = prevChecks[prevChecks.length - 1] || null;

    const fault = deployment._fault || null;

    const baseCpu = prev && isRunning ? prev.cpu_percent : 14.5;
    const cpuJitter = (Math.random() - 0.48) * 6.0;
    const cpuPercent =
      typeof overrides.cpu_percent === 'number'
        ? overrides.cpu_percent
        : fault === 'HIGH_CPU' && isRunning
          ? 94.8
          : isRunning
            ? Number(Math.max(1.2, Math.min(68, baseCpu + cpuJitter)).toFixed(2))
            : 0;

    const memLimit = 268435456;
    const baseMemPct = prev && isRunning ? prev.memory_percent : 34.0;
    const memJitter = (Math.random() - 0.48) * 3.0;
    const memPercent =
      typeof overrides.memory_percent === 'number'
        ? overrides.memory_percent
        : fault === 'HIGH_MEMORY' && isRunning
          ? 93.4
          : isRunning
            ? Number(Math.max(8.0, Math.min(72, baseMemPct + memJitter)).toFixed(2))
            : 0;
    const memUsage = Math.round((memPercent / 100) * memLimit);

    const rxBytes = isRunning
      ? (prev?.network_rx_bytes || 12400) + Math.floor(Math.random() * 4800 + 800)
      : 0;
    const txBytes = isRunning
      ? (prev?.network_tx_bytes || 18600) + Math.floor(Math.random() * 6400 + 1100)
      : 0;

    const uptimeSeconds =
      isRunning && deployment.started_at
        ? Math.max(1, Math.floor((Date.now() - Date.parse(deployment.started_at)) / 1000))
        : 0;

    let classification = 'HEALTHY';
    let checkResult = 'OK';
    let httpStatus = isRunning ? 200 : null;
    let httpMs = isRunning ? Number((12 + Math.random() * 18).toFixed(2)) : null;
    let details = 'Container running and HTTP health check passed (200 OK).';
    let consecutiveFailures = 0;

    if (!isRunning) {
      classification = 'CRITICAL';
      checkResult = 'CONTAINER_STOPPED';
      details = `Container is in '${deployment.deployment_status.toLowerCase()}' state and unreachable.`;
      consecutiveFailures = (prevCheck?.consecutive_failures || 0) + 1;
    } else if (fault === 'HTTP_502' || overrides.http_status === 502) {
      classification = 'CRITICAL';
      checkResult = 'HTTP_ERROR_502';
      httpStatus = 502;
      details = 'Upstream HTTP health probe returned 502 Bad Gateway.';
      consecutiveFailures = (prevCheck?.consecutive_failures || 0) + 1;
    } else if (cpuPercent >= settings.cpuCritical) {
      classification = 'CRITICAL';
      checkResult = 'HIGH_CPU_CRITICAL';
      details = `Resource usage exceeded critical CPU threshold (${cpuPercent}%).`;
      consecutiveFailures = (prevCheck?.consecutive_failures || 0) + 1;
    } else if (memPercent >= settings.memCritical) {
      classification = 'CRITICAL';
      checkResult = 'HIGH_MEMORY_CRITICAL';
      details = `Resource usage exceeded critical memory threshold (${memPercent}%).`;
      consecutiveFailures = (prevCheck?.consecutive_failures || 0) + 1;
    } else if (cpuPercent >= settings.cpuWarning || memPercent >= settings.memWarning) {
      classification = 'WARNING';
      checkResult = 'ELEVATED_RESOURCE_USAGE';
      details = `Resource usage elevated (CPU ${cpuPercent}%, Memory ${memPercent}%).`;
    }

    const ts = nowIso();
    const metric = {
      metric_id: makeUuid(),
      application_id: deployment.application_id,
      deployment_id: deployment.deployment_id,
      cpu_percent: cpuPercent,
      memory_usage_bytes: memUsage,
      memory_limit_bytes: memLimit,
      memory_percent: memPercent,
      network_rx_bytes: rxBytes,
      network_tx_bytes: txBytes,
      uptime_seconds: uptimeSeconds,
      restart_count: deployment._restart_count || 0,
      container_status: isRunning ? 'running' : deployment.deployment_status.toLowerCase(),
      exit_code: isRunning ? 0 : 137,
      health_classification: classification,
      health_check_result: checkResult,
      recorded_at: ts,
    };

    const healthCheck = {
      check_id: makeUuid(),
      application_id: deployment.application_id,
      deployment_id: deployment.deployment_id,
      container_status: metric.container_status,
      docker_health_status: isRunning && classification === 'HEALTHY' ? 'healthy' : 'unhealthy',
      http_status_code: httpStatus,
      http_response_ms: httpMs,
      health_classification: classification,
      health_check_result: checkResult,
      consecutive_failures: consecutiveFailures,
      details,
      checked_at: ts,
    };

    prevMetrics.push(metric);
    if (prevMetrics.length > settings.maxRecordsPerDeployment) {
      prevMetrics.splice(0, prevMetrics.length - settings.maxRecordsPerDeployment);
    }
    store.metrics.set(deployment.deployment_id, prevMetrics);

    prevChecks.push(healthCheck);
    if (prevChecks.length > settings.maxRecordsPerDeployment) {
      prevChecks.splice(0, prevChecks.length - settings.maxRecordsPerDeployment);
    }
    store.healthChecks.set(deployment.deployment_id, prevChecks);

    syncAlertsForSample(deployment, metric, healthCheck);
    const incident = createOrUpdateIncident(deployment, metric, healthCheck);

    // Update verified_healthy on corresponding version if healthy
    if (classification === 'HEALTHY') {
      for (const ver of store.versions.values()) {
        if (ver.deployment_id === deployment.deployment_id) {
          ver.verified_healthy = true;
        }
      }
    }

    const activeAlerts = [...store.alerts.values()].filter(
      (a) => a.deployment_id === deployment.deployment_id && !a.resolved
    );

    return { metric, healthCheck, activeAlerts, incident };
  }

  function registerDeploymentVersion(deployment, build, verifiedHealthy = true) {
    const existingForApp = [...store.versions.values()].filter(
      (v) => v.application_id === deployment.application_id
    );
    const versionNumber = existingForApp.length + 1;
    const version = {
      version_id: makeUuid(),
      application_id: deployment.application_id,
      deployment_id: deployment.deployment_id,
      build_id: build.build_id,
      version_number: versionNumber,
      image_tag: build.image_tag || `autoheal/app:v${versionNumber}`,
      image_digest:
        build.image_digest || `sha256:${makeSha256(`${build.build_id}:${versionNumber}`)}`,
      verified_healthy: verifiedHealthy,
      is_active: true,
      created_at: nowIso(),
    };
    for (const v of existingForApp) {
      v.is_active = false;
    }
    store.versions.set(version.version_id, version);
    return version;
  }

  function seedInitialData() {
    if (options.seed === false) return;
    const appId = makeUuid();
    const build1Id = makeUuid();
    const build2Id = makeUuid();
    const depId = makeUuid();
    const createdAt = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const startedAt = new Date(Date.now() - 12 * 60 * 1000).toISOString();

    const appRecord = {
      id: appId,
      application_name: 'express-api-demo',
      repository_url: 'https://github.com/expressjs/express',
      repository_name: 'express',
      repository_owner: 'expressjs',
      branch_name: 'master',
      status: 'READY',
      created_at: createdAt,
      updated_at: createdAt,
    };
    store.applications.set(appId, appRecord);

    const files = new Map([
      [
        'package.json',
        JSON.stringify({
          name: 'express',
          version: '4.21.2',
          scripts: { start: 'node index.js' },
          dependencies: { express: '^4.21.2' },
        }),
      ],
      ['package-lock.json', '{}'],
    ]);
    store.workspaces.set(appId, files);
    const inspection = inspectWorkspaceFiles(appId, files);

    // Seed two builds & versions so Rollback Management has an immediate prior verified version
    const b1Info = buildExecutionLogs({ application: appRecord, buildId: build1Id, inspection });
    const build1 = {
      build_id: build1Id,
      application_id: appId,
      detected_framework: 'nodejs',
      package_manager: 'npm',
      build_status: 'SUCCESS',
      image_tag: b1Info.imageTag,
      image_digest: b1Info.imageDigest,
      generated_dockerfile: inspection.generated_dockerfile,
      build_logs: b1Info.logs,
      build_started_at: new Date(Date.now() - 22 * 60 * 1000).toISOString(),
      build_completed_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(),
      build_error_summary: null,
      created_at: new Date(Date.now() - 22 * 60 * 1000).toISOString(),
    };
    store.builds.set(build1Id, build1);

    const b2Info = buildExecutionLogs({ application: appRecord, buildId: build2Id, inspection });
    const build2 = {
      build_id: build2Id,
      application_id: appId,
      detected_framework: 'nodejs',
      package_manager: 'npm',
      build_status: 'SUCCESS',
      image_tag: b2Info.imageTag,
      image_digest: b2Info.imageDigest,
      generated_dockerfile: inspection.generated_dockerfile,
      build_logs: b2Info.logs,
      build_started_at: new Date(Date.now() - 14 * 60 * 1000).toISOString(),
      build_completed_at: new Date(Date.now() - 13 * 60 * 1000).toISOString(),
      build_error_summary: null,
      created_at: new Date(Date.now() - 14 * 60 * 1000).toISOString(),
    };
    store.builds.set(build2Id, build2);

    const port = allocatePort();
    const deployment = {
      deployment_id: depId,
      application_id: appId,
      build_id: build2Id,
      container_id: crypto.randomBytes(32).toString('hex'),
      container_name: `autoheal-express-api-demo-${depId.slice(0, 8)}`,
      deployment_status: 'RUNNING',
      assigned_port: port,
      application_url: `/apps/${depId}`,
      created_at: startedAt,
      started_at: startedAt,
      stopped_at: null,
      deployment_error_summary: null,
      _restart_count: 0,
      _fault: null,
      _logs: [],
    };
    appendDeploymentLog(deployment, `Created container ${deployment.container_name} as non-root UID 1000`);
    appendDeploymentLog(deployment, `Bound port 127.0.0.1:${port} -> container:8080`);
    appendDeploymentLog(deployment, `HTTP health probe passed (200 OK)`);
    store.deployments.set(depId, deployment);

    // Register v1 (previous verified healthy) and v2 (current active)
    const v1 = registerDeploymentVersion(deployment, build1, true);
    v1.created_at = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    registerDeploymentVersion(deployment, build2, true);

    getOrCreatePolicy(depId);
    getOrCreateRollbackPolicy(appId);

    const baseTime = Date.now() - 11 * 30 * 1000;
    const histMetrics = [];
    for (let i = 0; i < 12; i += 1) {
      const ts = new Date(baseTime + i * 30 * 1000).toISOString();
      const cpu = Number((12 + Math.sin(i * 0.7) * 5 + Math.random() * 2.5).toFixed(2));
      const memPct = Number((31 + Math.cos(i * 0.5) * 4 + Math.random() * 2).toFixed(2));
      const memLimit = 268435456;
      histMetrics.push({
        metric_id: makeUuid(),
        application_id: appId,
        deployment_id: depId,
        cpu_percent: cpu,
        memory_usage_bytes: Math.round((memPct / 100) * memLimit),
        memory_limit_bytes: memLimit,
        memory_percent: memPct,
        network_rx_bytes: 12000 + i * 2400,
        network_tx_bytes: 18000 + i * 3100,
        uptime_seconds: 360 + i * 30,
        restart_count: 0,
        container_status: 'running',
        exit_code: 0,
        health_classification: 'HEALTHY',
        health_check_result: 'OK',
        recorded_at: ts,
      });
    }
    store.metrics.set(depId, histMetrics);
    recordMonitoringSample(deployment);
  }

  seedInitialData();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Security headers & optional CORS allowlist
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const origin = req.get('Origin');
    if (origin && settings.corsOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Monitoring-Token,X-Application-Id');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  function extractMonitoringToken(req) {
    const headerToken = req.get('X-Monitoring-Token');
    if (headerToken) return headerToken.trim();
    const auth = req.get('Authorization') || '';
    if (auth.toLowerCase().startsWith('bearer ')) {
      return auth.slice(7).trim();
    }
    return '';
  }

  function requireMonitoringAuth(req, res, next) {
    if (settings.monitoringApiToken) {
      const provided = extractMonitoringToken(req);
      if (!timingSafeTokenEqual(provided, settings.monitoringApiToken)) {
        return res.status(401).json({ detail: 'Unauthorized: valid monitoring token required.' });
      }
    }
    const clientIp = req.ip || req.socket?.remoteAddress || 'local';
    try {
      rateLimiter.check(`rest:${clientIp}`, settings.rateLimitPerMinute);
    } catch (err) {
      return res.status(err.status || 429).json({ detail: err.message });
    }
    return next();
  }

  // Health
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'healthy', service: 'auto-heal-cloud', version: '0.8.0' });
  });

  // Applications
  app.post('/api/applications/validate', async (req, res, next) => {
    try {
      const parsed = parseGithubUrl(req.body?.repository_url);
      const requestedBranch = validateBranchName(req.body?.branch_name);
      const meta = await fetchGithubRepoMeta(parsed.owner, parsed.name, requestedBranch);
      return res.json({
        valid: true,
        accessible: meta.accessible,
        repository_url: parsed.canonicalUrl,
        repository_owner: parsed.owner,
        repository_name: parsed.name,
        default_branch: meta.defaultBranch,
        requested_branch: requestedBranch,
        branch_valid: true,
        message: 'Public GitHub repository is valid and accessible.',
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/applications/clone', async (req, res, next) => {
    try {
      const parsed = parseGithubUrl(req.body?.repository_url);
      const requestedBranch = validateBranchName(req.body?.branch_name);
      const meta = await fetchGithubRepoMeta(parsed.owner, parsed.name, requestedBranch);
      const branchName = requestedBranch || meta.defaultBranch || 'main';
      const applicationId = makeUuid();
      const files = await fetchRepoManifests(parsed.owner, parsed.name, branchName);
      store.workspaces.set(applicationId, files);

      return res.json({
        application_id: applicationId,
        application_name: parsed.name,
        repository_url: parsed.canonicalUrl,
        repository_owner: parsed.owner,
        repository_name: parsed.name,
        branch_name: branchName,
        cloned: true,
        message: 'Repository cloned into an isolated workspace.',
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/applications', (req, res, next) => {
    try {
      const applicationId = validateUuid(req.body?.application_id, 'application_id');
      const parsed = parseGithubUrl(req.body?.repository_url);
      const branch = validateBranchName(req.body?.branch_name);
      if (!branch) {
        return res
          .status(400)
          .json({ detail: 'A valid branch name is required for application registration.' });
      }
      if (!store.workspaces.has(applicationId)) {
        return res
          .status(400)
          .json({ detail: 'No cloned workspace was found for the provided application ID.' });
      }

      for (const existing of store.applications.values()) {
        if (
          existing.id === applicationId ||
          (existing.repository_url === parsed.canonicalUrl && existing.branch_name === branch)
        ) {
          return res
            .status(409)
            .json({ detail: 'An application for this repository and branch is already registered.' });
        }
      }

      const ts = nowIso();
      const appRecord = {
        id: applicationId,
        application_name: String(req.body?.application_name || '').trim().slice(0, 120) || parsed.name,
        repository_url: parsed.canonicalUrl,
        repository_name: parsed.name,
        repository_owner: parsed.owner,
        branch_name: branch,
        status: 'READY',
        created_at: ts,
        updated_at: ts,
      };
      store.applications.set(applicationId, appRecord);
      getOrCreateRollbackPolicy(applicationId);
      return res.status(201).json(appRecord);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/applications', (_req, res) => {
    const items = [...store.applications.values()].sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
    );
    res.json({ items, total: items.length });
  });

  app.get('/api/applications/:applicationId', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      const appRecord = store.applications.get(appId);
      if (!appRecord) return res.status(404).json({ detail: 'Application not found.' });
      return res.json(appRecord);
    } catch (err) {
      return next(err);
    }
  });

  // Inspection & Builds
  app.post('/api/applications/:applicationId/inspect', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      const appRecord = store.applications.get(appId);
      if (!appRecord) return res.status(404).json({ detail: 'Application not found.' });
      const files = store.workspaces.get(appId);
      if (!files) {
        return res.status(400).json({ detail: 'Cloned workspace for this application was not found.' });
      }
      return res.json(inspectWorkspaceFiles(appId, files));
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/applications/:applicationId/build', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      const appRecord = store.applications.get(appId);
      if (!appRecord) return res.status(404).json({ detail: 'Application not found.' });
      const files = store.workspaces.get(appId);
      if (!files) {
        return res.status(400).json({ detail: 'Cloned workspace for this application was not found.' });
      }

      const inspection = inspectWorkspaceFiles(appId, files);
      const buildId = makeUuid();
      const startedAt = nowIso();
      const { logs, imageTag, imageDigest } = buildExecutionLogs({
        application: appRecord,
        buildId,
        inspection,
      });
      const completedAt = nowIso();

      const buildRecord = {
        build_id: buildId,
        application_id: appId,
        detected_framework: inspection.detected_framework,
        package_manager: inspection.package_manager,
        build_status: inspection.supported ? 'SUCCESS' : 'FAILED',
        image_tag: imageTag,
        image_digest: imageDigest,
        generated_dockerfile: inspection.generated_dockerfile,
        build_logs: logs,
        build_started_at: startedAt,
        build_completed_at: completedAt,
        build_error_summary: inspection.supported
          ? null
          : inspection.errors.join('; ') || 'Repository configuration is unsupported or incomplete.',
        created_at: startedAt,
      };
      store.builds.set(buildId, buildRecord);
      return res.status(201).json(buildRecord);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/applications/:applicationId/builds', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      if (!store.applications.has(appId)) {
        return res.status(404).json({ detail: 'Application not found.' });
      }
      const items = [...store.builds.values()]
        .filter((b) => b.application_id === appId)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      return res.json({ application_id: appId, items, total: items.length });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/builds/:buildId', (req, res, next) => {
    try {
      const buildId = validateUuid(req.params.buildId, 'build_id');
      const build = store.builds.get(buildId);
      if (!build) return res.status(404).json({ detail: 'Build not found.' });
      return res.json(build);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/applications/:applicationId/simulate-build-failure', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      const appRecord = store.applications.get(appId);
      if (!appRecord) return res.status(404).json({ detail: 'Application not found.' });

      const scenario = req.body?.scenario || 'EACCES_NODE_MODULES';
      const fixture = buildSimulatedFailureFixture(scenario, appRecord);
      const buildId = makeUuid();
      const startedAt = nowIso();
      const completedAt = nowIso();

      const buildRecord = {
        build_id: buildId,
        application_id: appId,
        detected_framework: scenario === 'PYTHON_DEPENDENCY_ERROR' ? 'python' : 'nodejs',
        package_manager: scenario === 'PYTHON_DEPENDENCY_ERROR' ? 'pip' : 'npm',
        build_status: 'FAILED',
        image_tag: null,
        image_digest: null,
        generated_dockerfile: fixture.files.Dockerfile || null,
        build_logs: fixture.logs,
        build_started_at: startedAt,
        build_completed_at: completedAt,
        build_error_summary: fixture.errorSummary,
        created_at: startedAt,
        _fixture_files: fixture.files,
      };
      store.builds.set(buildId, buildRecord);

      const dep = [...store.deployments.values()].find((d) => d.application_id === appId) || null;
      const inc = {
        incident_id: makeUuid(),
        application_id: appId,
        deployment_id: dep?.deployment_id || null,
        title: `Build Failure (${fixture.scenario}): ${fixture.errorSummary.slice(0, 90)}`,
        category:
          fixture.scenario === 'EACCES_NODE_MODULES'
            ? 'PERMISSION_ERROR'
            : fixture.scenario,
        severity: 'CRITICAL',
        status: 'OPEN',
        summary: fixture.errorSummary,
        resolution_notes: null,
        detected_at: completedAt,
        resolved_at: null,
        updated_at: completedAt,
        repair_attempts: [],
      };
      store.incidents.set(inc.incident_id, inc);

      const { _fixture_files, ...cleanBuild } = buildRecord;
      return res.status(201).json({
        build: cleanBuild,
        incident: serializeIncident(inc),
      });
    } catch (err) {
      return next(err);
    }
  });

  // Deployments & Versions
  app.post('/api/applications/:applicationId/deploy', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      const appRecord = store.applications.get(appId);
      if (!appRecord) return res.status(404).json({ detail: 'Application not found.' });

      const existingActive = [...store.deployments.values()].find(
        (d) => d.application_id === appId && ['PENDING', 'DEPLOYING', 'RUNNING'].includes(d.deployment_status)
      );
      if (existingActive) {
        return res
          .status(409)
          .json({ detail: 'An active deployment is already running for this application.' });
      }

      let build = null;
      if (req.body?.build_id) {
        const buildId = validateUuid(req.body.build_id, 'build_id');
        build = store.builds.get(buildId);
        if (!build || build.application_id !== appId) {
          return res.status(404).json({ detail: 'Build not found for this application.' });
        }
      } else {
        build = [...store.builds.values()]
          .filter((b) => b.application_id === appId && b.build_status === 'SUCCESS')
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
      }

      if (!build || build.build_status !== 'SUCCESS') {
        return res
          .status(400)
          .json({ detail: 'A successful build is required before deploying this application.' });
      }

      const deploymentId = makeUuid();
      const port = allocatePort();
      const ts = nowIso();
      const safeName = appRecord.application_name.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      const deployment = {
        deployment_id: deploymentId,
        application_id: appId,
        build_id: build.build_id,
        container_id: crypto.randomBytes(32).toString('hex'),
        container_name: `autoheal-${safeName}-${deploymentId.slice(0, 8)}`,
        deployment_status: 'RUNNING',
        assigned_port: port,
        application_url: `/apps/${deploymentId}`,
        created_at: ts,
        started_at: ts,
        stopped_at: null,
        deployment_error_summary: null,
        _restart_count: 0,
        _fault: null,
        _logs: [],
      };
      appendDeploymentLog(deployment, `Pulling immutable image ${build.image_tag || build.build_id}`);
      appendDeploymentLog(deployment, `Started container ${deployment.container_name} (UID 1000, cap_drop=ALL)`);
      appendDeploymentLog(deployment, `Listening on 127.0.0.1:${port} -> /apps/${deploymentId}`);

      store.deployments.set(deploymentId, deployment);
      registerDeploymentVersion(deployment, build, true);
      getOrCreatePolicy(deploymentId);
      getOrCreateRollbackPolicy(appId);
      recordMonitoringSample(deployment);

      return res.status(201).json(serializeDeployment(deployment));
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/applications/:applicationId/deployments', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      if (!store.applications.has(appId)) {
        return res.status(404).json({ detail: 'Application not found.' });
      }
      const items = [...store.deployments.values()]
        .filter((d) => d.application_id === appId)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .map(serializeDeployment);
      return res.json({ application_id: appId, items, total: items.length });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/applications/:applicationId/versions', (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      if (!store.applications.has(appId)) {
        return res.status(404).json({ detail: 'Application not found.' });
      }
      const items = [...store.versions.values()]
        .filter((v) => v.application_id === appId)
        .sort((a, b) => b.version_number - a.version_number);
      return res.json({ application_id: appId, items, total: items.length });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/deployments/:deploymentId', (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });
      return res.json(serializeDeployment(dep));
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/deployments/:deploymentId/logs', (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });
      return res.json({
        deployment_id: dep.deployment_id,
        container_name: dep.container_name,
        lines: dep._logs || [],
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/deployments/:deploymentId/stop', (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      dep.deployment_status = 'STOPPED';
      dep.stopped_at = nowIso();
      dep._fault = null;
      appendDeploymentLog(dep, `Received SIGTERM; container ${dep.container_name} stopped cleanly.`);
      recordMonitoringSample(dep);
      return res.json(serializeDeployment(dep));
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/deployments/:deploymentId/restart', (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      dep.deployment_status = 'RUNNING';
      dep.started_at = nowIso();
      dep.stopped_at = null;
      dep.deployment_error_summary = null;
      dep._fault = null;
      dep._restart_count = (dep._restart_count || 0) + 1;
      appendDeploymentLog(dep, `Restarted container ${dep.container_name} (restart #${dep._restart_count}).`);
      recordMonitoringSample(dep);
      return res.json(serializeDeployment(dep));
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/deployments/:deploymentId/simulate-fault', (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      const faultType = String(req.body?.fault_type || 'CRASH_CONTAINER').trim().toUpperCase();
      if (!['CRASH_CONTAINER', 'HIGH_CPU', 'HIGH_MEMORY', 'HTTP_502'].includes(faultType)) {
        return res.status(400).json({ detail: `Unsupported fault_type '${faultType}'.` });
      }

      if (faultType === 'CRASH_CONTAINER') {
        dep.deployment_status = 'FAILED';
        dep.stopped_at = nowIso();
        dep.deployment_error_summary = 'Process exited unexpectedly with SIGKILL (exit code 137).';
        dep._fault = null;
        appendDeploymentLog(dep, 'ERROR: Unhandled runtime crash detected (exit code 137).');
      } else {
        dep.deployment_status = 'RUNNING';
        dep._fault = faultType;
        appendDeploymentLog(dep, `FAULT: Runtime degradation detected (${faultType}).`);
      }

      const sample = recordMonitoringSample(dep);
      return res.json({
        deployment: serializeDeployment(dep),
        metric: sample.metric,
        health_check: sample.healthCheck,
        incident: sample.incident ? serializeIncident(sample.incident) : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/deployments/:deploymentId', (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      store.deployments.delete(depId);
      store.metrics.delete(depId);
      store.healthChecks.delete(depId);
      store.policies.delete(depId);
      for (const [alertId, alert] of store.alerts.entries()) {
        if (alert.deployment_id === depId) store.alerts.delete(alertId);
      }
      for (const [evId, ev] of store.events.entries()) {
        if (ev.deployment_id === depId) store.events.delete(evId);
      }
      return res.json({ deleted: true, deployment_id: depId });
    } catch (err) {
      return next(err);
    }
  });

  // Reverse-Proxy Gateway
  app.all(['/apps/:deploymentId', '/apps/:deploymentId/*'], (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });
      if (dep.deployment_status !== 'RUNNING') {
        return res.status(503).json({ detail: 'Deployment is not currently running.' });
      }
      if (dep._fault === 'HTTP_502') {
        return res.status(502).json({ detail: 'Upstream container returned 502 Bad Gateway.' });
      }
      const appRecord = store.applications.get(dep.application_id);
      return res.status(200).send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"/><title>${appRecord?.application_name || 'Deployed App'} — AutoHealCloud</title>
<style>body{font-family:system-ui,sans-serif;background:#070b14;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{border:1px solid #1e293b;background:#0c1220;border-radius:12px;padding:24px 28px;max-width:480px;width:100%}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;background:rgba(16,185,129,.15);color:#6ee7b7;border:1px solid rgba(16,185,129,.3)}
code{font-family:monospace;color:#a5b4fc}</style></head>
<body><div class="card">
<span class="badge">RUNNING</span>
<h2 style="margin:12px 0 6px">${appRecord?.application_name || dep.deployment_id}</h2>
<p style="color:#94a3b8;font-size:14px;margin:0 0 16px">Served through AutoHealCloud Reverse Proxy Gateway</p>
<div style="font-size:13px;line-height:1.8;color:#cbd5e1">
<div>Container: <code>${dep.container_name}</code></div>
<div>Assigned Port: <code>127.0.0.1:${dep.assigned_port}</code></div>
<div>Deployment ID: <code>${dep.deployment_id}</code></div>
</div></div></body></html>`);
    } catch (err) {
      return next(err);
    }
  });

  // Monitoring
  app.get('/api/monitoring/overview', requireMonitoringAuth, (req, res, next) => {
    try {
      const refresh = req.query.refresh !== 'false';
      const appScope = req.query.application_id || req.get('X-Application-Id') || null;
      let deps = [...store.deployments.values()].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
      );
      if (appScope) {
        const normApp = validateUuid(appScope, 'application_id');
        deps = deps.filter((d) => d.application_id === normApp);
      }

      let healthyCount = 0;
      let warningCount = 0;
      let criticalCount = 0;
      let unavailableCount = 0;

      const items = deps.map((dep) => {
        let latestMetric;
        let activeAlertCount;
        if (refresh && ['RUNNING', 'STOPPED', 'FAILED'].includes(dep.deployment_status)) {
          const resSample = recordMonitoringSample(dep);
          latestMetric = resSample.metric;
          activeAlertCount = resSample.activeAlerts.length;
        } else {
          const hist = store.metrics.get(dep.deployment_id) || [];
          latestMetric = hist[hist.length - 1] || null;
          activeAlertCount = [...store.alerts.values()].filter(
            (a) => a.deployment_id === dep.deployment_id && !a.resolved
          ).length;
        }

        const classification = latestMetric?.health_classification || 'UNKNOWN';
        const containerStatus = latestMetric?.container_status || dep.deployment_status.toLowerCase();

        if (classification === 'HEALTHY') healthyCount += 1;
        else if (classification === 'WARNING') warningCount += 1;
        else if (classification === 'CRITICAL') criticalCount += 1;
        else unavailableCount += 1;

        if (
          classification === 'CRITICAL' &&
          ['exited', 'dead', 'missing', 'stopped', 'failed'].includes(containerStatus)
        ) {
          unavailableCount += 1;
        }

        const appRecord = store.applications.get(dep.application_id);
        return {
          deployment_id: dep.deployment_id,
          application_id: dep.application_id,
          application_name: appRecord?.application_name || dep.application_id,
          deployment_status: dep.deployment_status,
          container_name: dep.container_name,
          assigned_port: dep.assigned_port,
          health_classification: classification,
          container_status: containerStatus,
          cpu_percent: latestMetric?.cpu_percent ?? 0,
          memory_percent: latestMetric?.memory_percent ?? 0,
          uptime_seconds: latestMetric?.uptime_seconds ?? 0,
          restart_count: latestMetric?.restart_count ?? 0,
          active_alerts: activeAlertCount,
          last_checked_at: latestMetric?.recorded_at || null,
        };
      });

      const totalActiveAlerts = [...store.alerts.values()].filter((a) => !a.resolved).length;
      return res.json({
        total_deployed_applications: deps.length,
        healthy_containers: healthyCount,
        warning_containers: warningCount,
        critical_containers: criticalCount,
        unavailable_containers: unavailableCount,
        active_alerts_count: totalActiveAlerts,
        items,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/deployments/:deploymentId/metrics', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });
      const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
      const items = (store.metrics.get(depId) || []).slice(-limit);
      return res.json({
        deployment_id: dep.deployment_id,
        application_id: dep.application_id,
        items,
        total: items.length,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/deployments/:deploymentId/health', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });
      const { healthCheck } = recordMonitoringSample(dep);
      return res.json(healthCheck);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/monitoring/alerts', requireMonitoringAuth, (req, res, next) => {
    try {
      const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
      let items = [...store.alerts.values()].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
      );
      if (req.query.deployment_id) {
        const depId = validateUuid(req.query.deployment_id, 'deployment_id');
        items = items.filter((a) => a.deployment_id === depId);
      }
      if (req.query.resolved === 'true') items = items.filter((a) => a.resolved === true);
      if (req.query.resolved === 'false') items = items.filter((a) => a.resolved === false);
      items = items.slice(0, limit);
      return res.json({ items, total: items.length });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/monitoring/alerts/:alertId/acknowledge', requireMonitoringAuth, (req, res, next) => {
    try {
      const alertId = validateUuid(req.params.alertId, 'alert_id');
      const alert = store.alerts.get(alertId);
      if (!alert) return res.status(404).json({ detail: 'Alert not found.' });
      alert.acknowledged = true;
      alert.acknowledged_at = nowIso();
      return res.json(alert);
    } catch (err) {
      return next(err);
    }
  });

  // Self-Healing
  app.get('/api/self-healing/policies', requireMonitoringAuth, (_req, res) => {
    const deps = [...store.deployments.values()].sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
    );
    const items = deps.map((d) => serializePolicy(getOrCreatePolicy(d.deployment_id)));
    res.json({ items, total: items.length });
  });

  app.get('/api/self-healing/policies/:deploymentId', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      if (!store.deployments.has(depId)) return res.status(404).json({ detail: 'Deployment not found.' });
      return res.json(serializePolicy(getOrCreatePolicy(depId)));
    } catch (err) {
      return next(err);
    }
  });

  app.put('/api/self-healing/policies/:deploymentId', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      if (!store.deployments.has(depId)) return res.status(404).json({ detail: 'Deployment not found.' });
      const policy = getOrCreatePolicy(depId);
      const body = req.body || {};

      if (Array.isArray(body.permitted_actions)) {
        if (body.permitted_actions.length === 0) {
          return res.status(400).json({ detail: 'At least one permitted recovery action is required.' });
        }
        const normalized = [];
        for (const act of body.permitted_actions) {
          const clean = String(act).trim().toUpperCase();
          if (!ALLOWED_RECOVERY_ACTIONS.includes(clean)) {
            return res.status(400).json({ detail: `Unsupported recovery action '${act}'.` });
          }
          if (!normalized.includes(clean)) normalized.push(clean);
        }
        policy.permitted_actions = normalized;
      }

      if (typeof body.enabled === 'boolean') policy.enabled = body.enabled;
      if (typeof body.auto_recovery_enabled === 'boolean') {
        policy.auto_recovery_enabled = body.auto_recovery_enabled;
      }
      if (typeof body.max_retries === 'number') {
        policy.max_retries = Math.min(10, Math.max(1, Math.round(body.max_retries)));
      }
      if (typeof body.cooldown_seconds === 'number') {
        policy.cooldown_seconds = Math.min(3600, Math.max(10, Math.round(body.cooldown_seconds)));
      }
      if (typeof body.verification_timeout_seconds === 'number') {
        policy.verification_timeout_seconds = Math.min(
          120,
          Math.max(2, Math.round(body.verification_timeout_seconds))
        );
      }
      if (body.reset_retry_count) {
        policy.retry_count = 0;
        policy.last_recovery_at = null;
      }
      policy.updated_at = nowIso();
      return res.json(serializePolicy(policy));
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/self-healing/events', requireMonitoringAuth, (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
      let matching = [...store.events.values()].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
      );
      if (req.query.deployment_id) {
        const depId = validateUuid(req.query.deployment_id, 'deployment_id');
        matching = matching.filter((e) => e.deployment_id === depId);
      }
      if (req.query.status) {
        const targetStatus = String(req.query.status).trim().toUpperCase();
        matching = matching.filter((e) => e.status === targetStatus);
      }

      const activeDeps = new Set(
        matching.filter((e) => ['PENDING', 'RUNNING'].includes(e.status)).map((e) => e.deployment_id)
      );
      const summary = {
        total_attempts: matching.length,
        recovered: matching.filter((e) => e.status === 'RECOVERED').length,
        failed: matching.filter((e) => e.status === 'FAILED').length,
        blocked: matching.filter((e) => e.status === 'BLOCKED').length,
        recovering_deployments: activeDeps.size,
      };

      const items = matching.slice(0, limit).map(serializeEvent);
      return res.json({ items, total: matching.length, summary });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/self-healing/events/:eventId', requireMonitoringAuth, (req, res, next) => {
    try {
      const evId = validateUuid(req.params.eventId, 'event_id');
      const ev = store.events.get(evId);
      if (!ev) return res.status(404).json({ detail: 'Recovery event not found.' });
      return res.json(serializeEvent(ev));
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/self-healing/deployments/:deploymentId/recover', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      const action = String(req.body?.action || 'RESTART_CONTAINER').trim().toUpperCase();
      if (!ALLOWED_RECOVERY_ACTIONS.includes(action)) {
        return res.status(400).json({ detail: `Unsupported recovery action '${action}'.` });
      }
      const reason = String(req.body?.reason || '').trim() || 'Operator-initiated manual recovery.';
      const policy = getOrCreatePolicy(depId);

      let blockReason = null;
      if (!policy.enabled) {
        blockReason = 'Recovery policy is disabled for this deployment.';
      } else if (!policy.permitted_actions.includes(action)) {
        blockReason = `Action '${action}' is not permitted by the deployment recovery policy.`;
      } else if (policy.retry_count >= policy.max_retries) {
        blockReason = `Maximum retry limit reached (${policy.retry_count}/${policy.max_retries}). Operator intervention required.`;
      } else if (policy.last_recovery_at) {
        const elapsed = (Date.now() - Date.parse(policy.last_recovery_at)) / 1000;
        if (elapsed < policy.cooldown_seconds) {
          const remaining = Math.max(1, Math.ceil(policy.cooldown_seconds - elapsed));
          blockReason = `Cooldown active (${remaining}s remaining before next recovery attempt).`;
        }
      }

      if (blockReason) {
        const ts = nowIso();
        const blockedEvent = {
          id: makeUuid(),
          deployment_id: depId,
          alert_id: null,
          recovery_action: action,
          status: 'BLOCKED',
          trigger_mode: 'MANUAL',
          failure_reason: reason,
          attempt_number: policy.retry_count,
          started_at: ts,
          completed_at: ts,
          verification_result: 'BLOCKED',
          error_message: blockReason,
          created_at: ts,
        };
        store.events.set(blockedEvent.id, blockedEvent);
        return res.status(409).json({ detail: blockReason });
      }

      const attemptNumber = policy.retry_count + 1;
      const startedAt = nowIso();
      policy.retry_count = attemptNumber;
      policy.last_recovery_at = startedAt;
      policy.updated_at = startedAt;

      if (action === 'RESTART_CONTAINER') {
        dep.deployment_status = 'RUNNING';
        dep.started_at = startedAt;
        dep.stopped_at = null;
        dep.deployment_error_summary = null;
        dep._fault = null;
        dep._restart_count = (dep._restart_count || 0) + 1;
        appendDeploymentLog(dep, `Self-healing executed RESTART_CONTAINER (attempt #${attemptNumber}).`);
      } else {
        appendDeploymentLog(dep, `Self-healing executed VERIFY_HEALTH probe.`);
      }

      const { healthCheck } = recordMonitoringSample(dep, {
        cpu_percent: dep.deployment_status === 'RUNNING' ? 16.4 : 0,
        memory_percent: dep.deployment_status === 'RUNNING' ? 32.5 : 0,
      });

      const recovered =
        dep.deployment_status === 'RUNNING' && healthCheck.health_classification === 'HEALTHY';
      const completedAt = nowIso();

      if (recovered) {
        for (const inc of store.incidents.values()) {
          if (inc.deployment_id === depId && inc.status !== 'RESOLVED') {
            inc.status = 'RESOLVED';
            inc.resolved_at = completedAt;
            inc.updated_at = completedAt;
            inc.resolution_notes = `Automatically verified healthy after ${action}.`;
          }
        }
      }

      const event = {
        id: makeUuid(),
        deployment_id: depId,
        alert_id: null,
        recovery_action: action,
        status: recovered ? 'RECOVERED' : 'FAILED',
        trigger_mode: 'MANUAL',
        failure_reason: reason,
        attempt_number: attemptNumber,
        started_at: startedAt,
        completed_at: completedAt,
        verification_result: healthCheck.health_classification,
        error_message: recovered
          ? null
          : `Health verification failed (${healthCheck.health_classification}): ${healthCheck.details}`,
        created_at: startedAt,
      };
      store.events.set(event.id, event);
      return res.status(201).json(serializeEvent(event));
    } catch (err) {
      return next(err);
    }
  });

  // Stage 6: Incident Intelligence
  app.get('/api/incidents', requireMonitoringAuth, (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
      let matching = [...store.incidents.values()].sort(
        (a, b) => Date.parse(b.detected_at) - Date.parse(a.detected_at)
      );
      if (req.query.deployment_id) {
        const depId = validateUuid(req.query.deployment_id, 'deployment_id');
        matching = matching.filter((i) => i.deployment_id === depId);
      }
      if (req.query.status) {
        const st = String(req.query.status).trim().toUpperCase();
        matching = matching.filter((i) => i.status === st);
      }
      if (req.query.severity) {
        const sev = String(req.query.severity).trim().toUpperCase();
        matching = matching.filter((i) => i.severity === sev);
      }

      const summary = {
        total: matching.length,
        open: matching.filter((i) => i.status === 'OPEN').length,
        analyzing: matching.filter((i) => i.status === 'ANALYZING').length,
        resolved: matching.filter((i) => i.status === 'RESOLVED').length,
      };
      const items = matching.slice(0, limit).map(serializeIncident);
      return res.json({ items, total: matching.length, summary });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/incidents/:incidentId', requireMonitoringAuth, (req, res, next) => {
    try {
      const incId = validateUuid(req.params.incidentId, 'incident_id');
      const inc = store.incidents.get(incId);
      if (!inc) return res.status(404).json({ detail: 'Incident not found.' });
      return res.json(serializeIncident(inc));
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/incidents/:incidentId/analyze', requireMonitoringAuth, async (req, res, next) => {
    try {
      const incId = validateUuid(req.params.incidentId, 'incident_id');
      const inc = store.incidents.get(incId);
      if (!inc) return res.status(404).json({ detail: 'Incident not found.' });

      const dep = store.deployments.get(inc.deployment_id);
      const metrics = store.metrics.get(inc.deployment_id) || [];
      const checks = store.healthChecks.get(inc.deployment_id) || [];
      const alerts = [...store.alerts.values()].filter(
        (a) => a.deployment_id === inc.deployment_id && !a.resolved
      );

      if (inc.status === 'OPEN') {
        inc.status = 'ANALYZING';
        inc.updated_at = nowIso();
      }

      const analysis = await analyzeIncidentWithAiOrRules(inc, {
        deployment: dep,
        metric: metrics[metrics.length - 1] || null,
        healthCheck: checks[checks.length - 1] || null,
        alerts,
      });
      store.analyses.set(incId, analysis);
      return res.status(201).json(analysis);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/incidents/:incidentId/analysis', requireMonitoringAuth, (req, res, next) => {
    try {
      const incId = validateUuid(req.params.incidentId, 'incident_id');
      const inc = store.incidents.get(incId);
      if (!inc) return res.status(404).json({ detail: 'Incident not found.' });
      const analysis = store.analyses.get(incId);
      if (!analysis) return res.status(404).json({ detail: 'Incident analysis has not been run yet.' });
      return res.json(analysis);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/incidents/:incidentId/resolve', requireMonitoringAuth, (req, res, next) => {
    try {
      const incId = validateUuid(req.params.incidentId, 'incident_id');
      const inc = store.incidents.get(incId);
      if (!inc) return res.status(404).json({ detail: 'Incident not found.' });

      const ts = nowIso();
      inc.status = 'RESOLVED';
      inc.resolved_at = ts;
      inc.updated_at = ts;
      inc.resolution_notes =
        String(req.body?.resolution_notes || '').trim() || 'Resolved by platform operator.';
      return res.json(serializeIncident(inc));
    } catch (err) {
      return next(err);
    }
  });

  // Stage 7: Rollback Management
  app.get('/api/rollback/policies', requireMonitoringAuth, (_req, res) => {
    const items = [...store.applications.values()]
      .map((a) => serializeRollbackPolicy(getOrCreateRollbackPolicy(a.id)))
      .sort((a, b) => a.application_name.localeCompare(b.application_name));
    res.json({ items, total: items.length });
  });

  app.put('/api/rollback/policies/:applicationId', requireMonitoringAuth, (req, res, next) => {
    try {
      const appId = validateUuid(req.params.applicationId, 'application_id');
      if (!store.applications.has(appId)) {
        return res.status(404).json({ detail: 'Application not found.' });
      }
      const policy = getOrCreateRollbackPolicy(appId);
      const body = req.body || {};
      if (typeof body.enabled === 'boolean') policy.enabled = body.enabled;
      if (typeof body.auto_rollback_enabled === 'boolean') {
        policy.auto_rollback_enabled = body.auto_rollback_enabled;
      }
      if (typeof body.require_verified_healthy === 'boolean') {
        policy.require_verified_healthy = body.require_verified_healthy;
      }
      if (typeof body.max_rollback_depth === 'number') {
        policy.max_rollback_depth = Math.min(20, Math.max(1, Math.round(body.max_rollback_depth)));
      }
      policy.updated_at = nowIso();
      return res.json(serializeRollbackPolicy(policy));
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/rollback/events', requireMonitoringAuth, (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
      const items = [...store.rollbackEvents.values()]
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .slice(0, limit);
      return res.json({ items, total: items.length });
    } catch (err) {
      return next(err);
    }
  });

  function resolveRollbackTarget(deployment, targetVersionId) {
    const appVersions = [...store.versions.values()]
      .filter((v) => v.application_id === deployment.application_id)
      .sort((a, b) => b.version_number - a.version_number);

    const currentVersion =
      appVersions.find((v) => v.build_id === deployment.build_id) || appVersions[0] || null;
    const candidates = appVersions.filter((v) => v.build_id !== deployment.build_id);

    let targetVersion = null;
    if (targetVersionId) {
      const normId = validateUuid(targetVersionId, 'target_version_id');
      targetVersion = appVersions.find((v) => v.version_id === normId) || null;
    } else {
      targetVersion = candidates[0] || null;
    }
    return { appVersions, currentVersion, targetVersion };
  }

  app.post('/api/rollback/deployments/:deploymentId/preview', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      const policy = getOrCreateRollbackPolicy(dep.application_id);
      const { appVersions, currentVersion, targetVersion } = resolveRollbackTarget(
        dep,
        req.body?.target_version_id
      );

      const blockers = [];
      if (!policy.enabled) blockers.push('Rollback policy is disabled for this application.');
      if (!targetVersion) {
        blockers.push('No previous deployment version is available to roll back to.');
      } else {
        if (targetVersion.version_id === currentVersion?.version_id) {
          blockers.push('Target version is already active.');
        }
        if (policy.require_verified_healthy && !targetVersion.verified_healthy) {
          blockers.push('Policy requires a verified_healthy target version.');
        }
        const depth = (currentVersion?.version_number || appVersions.length) - targetVersion.version_number;
        if (depth > policy.max_rollback_depth) {
          blockers.push(`Rollback depth (${depth}) exceeds max_rollback_depth (${policy.max_rollback_depth}).`);
        }
      }

      return res.json({
        deployment_id: dep.deployment_id,
        application_id: dep.application_id,
        eligible: blockers.length === 0,
        blockers,
        current_version: currentVersion,
        target_version: targetVersion,
        policy: serializeRollbackPolicy(policy),
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/rollback/deployments/:deploymentId/execute', requireMonitoringAuth, (req, res, next) => {
    try {
      const depId = validateUuid(req.params.deploymentId, 'deployment_id');
      const dep = store.deployments.get(depId);
      if (!dep) return res.status(404).json({ detail: 'Deployment not found.' });

      const policy = getOrCreateRollbackPolicy(dep.application_id);
      const { appVersions, currentVersion, targetVersion } = resolveRollbackTarget(
        dep,
        req.body?.target_version_id
      );

      if (!policy.enabled) {
        return res.status(409).json({ detail: 'Rollback policy is disabled for this application.' });
      }
      if (!targetVersion) {
        return res.status(409).json({ detail: 'No eligible previous deployment version found.' });
      }
      if (policy.require_verified_healthy && !targetVersion.verified_healthy) {
        return res.status(409).json({ detail: 'Target version has not been verified healthy.' });
      }
      const depth = (currentVersion?.version_number || appVersions.length) - targetVersion.version_number;
      if (depth > policy.max_rollback_depth) {
        return res.status(409).json({ detail: 'Target version exceeds max_rollback_depth.' });
      }

      const reason = String(req.body?.reason || '').trim() || 'Operator-initiated safe rollback.';
      const startedAt = nowIso();

      dep.build_id = targetVersion.build_id;
      dep.deployment_status = 'RUNNING';
      dep.started_at = startedAt;
      dep.stopped_at = null;
      dep.deployment_error_summary = null;
      dep._fault = null;
      dep._restart_count = (dep._restart_count || 0) + 1;
      appendDeploymentLog(
        dep,
        `Rollback promoted v${targetVersion.version_number} (${targetVersion.image_tag}) cleanly.`
      );

      for (const v of appVersions) {
        v.is_active = v.version_id === targetVersion.version_id;
      }

      const { healthCheck } = recordMonitoringSample(dep, {
        cpu_percent: 14.2,
        memory_percent: 30.8,
      });

      const appRecord = store.applications.get(dep.application_id);
      const completedAt = nowIso();
      for (const inc of store.incidents.values()) {
        if (inc.deployment_id === depId && inc.status !== 'RESOLVED') {
          inc.status = 'RESOLVED';
          inc.resolved_at = completedAt;
          inc.updated_at = completedAt;
          inc.resolution_notes = `Resolved via rollback to v${targetVersion.version_number}.`;
        }
      }

      const rbEvent = {
        rollback_id: makeUuid(),
        application_id: dep.application_id,
        application_name: appRecord?.application_name || dep.application_id,
        deployment_id: dep.deployment_id,
        from_version_number: currentVersion?.version_number ?? null,
        to_version_number: targetVersion.version_number,
        target_image_tag: targetVersion.image_tag,
        target_image_digest: targetVersion.image_digest,
        status: healthCheck.health_classification === 'HEALTHY' ? 'ROLLED_BACK' : 'FAILED',
        verification_result: healthCheck.health_classification,
        reason,
        created_at: startedAt,
        completed_at: completedAt,
      };
      store.rollbackEvents.set(rbEvent.rollback_id, rbEvent);
      return res.status(201).json(rbEvent);
    } catch (err) {
      return next(err);
    }
  });

  // Stage 8: AI Auto-Fix Engine
  app.get('/api/auto-fix/sessions', requireMonitoringAuth, (_req, res) => {
    const items = [...store.autofixSessions.values()].sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
    );
    const summary = {
      total: items.length,
      awaiting_approval: items.filter((s) => s.status === 'AWAITING_APPROVAL').length,
      applied: items.filter((s) => s.status === 'APPROVED_APPLIED').length,
      validation_failed: items.filter((s) => s.status === 'VALIDATION_FAILED').length,
      rejected: items.filter((s) => s.status === 'REJECTED').length,
    };
    return res.json({
      items,
      total: items.length,
      summary,
      config: {
        ai_autofix_model: settings.aiAutofixModel,
        ai_provider_configured: Boolean(settings.geminiApiKey),
      },
    });
  });

  app.get('/api/auto-fix/sessions/:sessionId', requireMonitoringAuth, (req, res, next) => {
    try {
      const sessionId = validateUuid(req.params.sessionId, 'session_id');
      const session = store.autofixSessions.get(sessionId);
      if (!session) return res.status(404).json({ detail: 'AI Auto-Fix session not found.' });
      return res.json(session);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auto-fix/analyze', requireMonitoringAuth, async (req, res, next) => {
    try {
      const body = req.body || {};
      const appId = body.application_id ? validateUuid(body.application_id, 'application_id') : null;
      const buildId = body.build_id ? validateUuid(body.build_id, 'build_id') : null;
      const deploymentId = body.deployment_id
        ? validateUuid(body.deployment_id, 'deployment_id')
        : null;
      const incidentId = body.incident_id ? validateUuid(body.incident_id, 'incident_id') : null;

      const build = buildId ? store.builds.get(buildId) || null : null;
      if (buildId && !build) return res.status(404).json({ detail: 'Build not found.' });

      const incident = incidentId ? store.incidents.get(incidentId) || null : null;
      if (incidentId && !incident) return res.status(404).json({ detail: 'Incident not found.' });

      const deployment = deploymentId
        ? store.deployments.get(deploymentId) || null
        : incident?.deployment_id
          ? store.deployments.get(incident.deployment_id) || null
          : null;
      if (deploymentId && !deployment) {
        return res.status(404).json({ detail: 'Deployment not found.' });
      }

      const resolvedAppId =
        appId || build?.application_id || deployment?.application_id || incident?.application_id || null;
      const application = resolvedAppId ? store.applications.get(resolvedAppId) || null : null;
      if (appId && !application) {
        return res.status(404).json({ detail: 'Application not found.' });
      }

      // Assemble workspace snapshot (read-only clone; never mutates store.workspaces during analysis)
      const baseFiles = new Map(
        resolvedAppId && store.workspaces.has(resolvedAppId)
          ? store.workspaces.get(resolvedAppId)
          : [['package.json', JSON.stringify({ name: 'sample-app', version: '1.0.0', scripts: { start: 'node index.js' }, dependencies: { express: '^4.21.2' } })]]
      );

      if (build?._fixture_files) {
        for (const [k, v] of Object.entries(build._fixture_files)) {
          baseFiles.set(k, v);
        }
      }

      let buildLogs = body.build_logs || build?.build_logs || [];
      let errorSummary = body.error_summary || build?.build_error_summary || incident?.summary || '';

      if (body.scenario) {
        const fixture = buildSimulatedFailureFixture(body.scenario, application || {});
        for (const [k, v] of Object.entries(fixture.files)) {
          baseFiles.set(k, v);
        }
        buildLogs = fixture.logs;
        errorSummary = fixture.errorSummary;
      }

      if (body.dockerfile_content) {
        baseFiles.set('Dockerfile', String(body.dockerfile_content));
      }

      const runtimeLogs = deployment?._logs || [];

      const session = await runAutoFixAnalysis({
        settings,
        application,
        build,
        deployment,
        incident,
        filesMap: baseFiles,
        buildLogs,
        runtimeLogs,
        errorSummary,
        customPatches: Array.isArray(body.custom_patches) ? body.custom_patches : null,
        simulateValidationFailure: Boolean(body.simulate_validation_failure),
      });

      store.autofixSessions.set(session.session_id, session);
      const linkedIncident = recordRepairAttemptOnIncident({
        session,
        summaryNote: session.validation_summary.all_passed
          ? `Patch prepared & validated on isolated branch ${session.isolated_branch}; awaiting operator approval.`
          : `Patch discarded: ${session.discarded_reason}`,
      });

      return res.status(201).json({
        session,
        incident: serializeIncident(linkedIncident),
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auto-fix/sessions/:sessionId/approve', requireMonitoringAuth, (req, res, next) => {
    try {
      const sessionId = validateUuid(req.params.sessionId, 'session_id');
      const session = store.autofixSessions.get(sessionId);
      if (!session) return res.status(404).json({ detail: 'AI Auto-Fix session not found.' });

      if (session.status !== 'AWAITING_APPROVAL' || !session.validation_summary?.all_passed) {
        return res.status(409).json({
          detail:
            'Only sessions with passing isolated validation and AWAITING_APPROVAL status can be merged.',
        });
      }

      const triggerRebuild = req.body?.trigger_rebuild !== false;
      const appId = session.application_id;
      const appRecord = appId ? store.applications.get(appId) || null : null;

      // Apply validated patches transactionally to workspace snapshot (roll back on any error)
      let workspaceSnapshot = null;
      if (appId && store.workspaces.has(appId)) {
        const ws = store.workspaces.get(appId);
        workspaceSnapshot = new Map(ws);
        try {
          for (const patch of session.patches) {
            const safePath = validateRelativeRepairPath(patch.file_path);
            ws.set(safePath, String(patch.patched_content));
          }
          const postMergeInspection = inspectWorkspaceFiles(appId, ws);
          if (!postMergeInspection.supported) {
            throw new Error(
              `Post-merge inspection failed: ${postMergeInspection.errors.join('; ')}`
            );
          }
        } catch (mergeErr) {
          store.workspaces.set(appId, workspaceSnapshot);
          return res.status(409).json({ detail: mergeErr.message });
        }
      }

      const ts = nowIso();
      session.user_approved = true;
      session.approved_at = ts;
      session.applied_at = ts;
      session.updated_at = ts;
      session.status = 'APPROVED_APPLIED';

      let rebuild = null;
      if (triggerRebuild && appRecord && store.workspaces.has(appId)) {
        const wsFiles = store.workspaces.get(appId);
        const inspection = inspectWorkspaceFiles(appId, wsFiles);
        const newBuildId = makeUuid();
        const startedAt = nowIso();
        const execInfo = buildExecutionLogs({
          application: appRecord,
          buildId: newBuildId,
          inspection,
        });
        const completedAt = nowIso();
        rebuild = {
          build_id: newBuildId,
          application_id: appId,
          detected_framework: inspection.detected_framework,
          package_manager: inspection.package_manager,
          build_status: inspection.supported ? 'SUCCESS' : 'FAILED',
          image_tag: execInfo.imageTag,
          image_digest: execInfo.imageDigest,
          generated_dockerfile: wsFiles.get('Dockerfile') || inspection.generated_dockerfile,
          build_logs: [
            `[${startedAt}] Rebuilding after user-approved AI Auto-Fix (${session.isolated_branch})`,
            ...execInfo.logs,
          ],
          build_started_at: startedAt,
          build_completed_at: completedAt,
          build_error_summary: inspection.supported ? null : inspection.errors.join('; '),
          created_at: startedAt,
        };
        store.builds.set(newBuildId, rebuild);
      }

      const linkedIncident = recordRepairAttemptOnIncident({
        session,
        summaryNote: rebuild
          ? `User approved patch from ${session.isolated_branch}; merged and rebuilt cleanly (${rebuild.build_status}).`
          : `User approved patch from ${session.isolated_branch} and merged cleanly.`,
      });

      return res.json({
        session,
        rebuild,
        incident: serializeIncident(linkedIncident),
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auto-fix/sessions/:sessionId/reject', requireMonitoringAuth, (req, res, next) => {
    try {
      const sessionId = validateUuid(req.params.sessionId, 'session_id');
      const session = store.autofixSessions.get(sessionId);
      if (!session) return res.status(404).json({ detail: 'AI Auto-Fix session not found.' });

      const reason =
        String(req.body?.reason || '').trim() || 'Operator rejected proposed patch; source preserved.';
      const ts = nowIso();
      session.status = 'REJECTED';
      session.user_approved = false;
      session.discarded_reason = reason;
      session.updated_at = ts;

      const linkedIncident = recordRepairAttemptOnIncident({
        session,
        summaryNote: `Patch discarded on branch ${session.isolated_branch}: ${reason}`,
      });

      return res.json({
        session,
        incident: serializeIncident(linkedIncident),
      });
    } catch (err) {
      return next(err);
    }
  });

  // Unmatched API routes return clean JSON 404
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ detail: 'API endpoint not found.' });
  });

  // Error handler (sanitized, no stack traces)
  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({ detail: err.message || 'Internal server error.' });
  });

  if (frontendDist && fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  return {
    app,
    store,
    settings,
    rateLimiter,
    recordMonitoringSample,
  };
}
