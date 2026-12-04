const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const MONITORING_TOKEN_STORAGE_KEY = 'autohealcloud_monitoring_token';

export function getMonitoringToken() {
  const envToken = (import.meta.env.VITE_MONITORING_TOKEN || '').trim();
  if (envToken) return envToken;
  try {
    return (window.sessionStorage.getItem(MONITORING_TOKEN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setMonitoringToken(token) {
  try {
    if (token && token.trim()) {
      window.sessionStorage.setItem(MONITORING_TOKEN_STORAGE_KEY, token.trim());
    } else {
      window.sessionStorage.removeItem(MONITORING_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function monitoringHeaders(extra = {}) {
  const token = getMonitoringToken();
  return {
    ...(token ? { 'X-Monitoring-Token': token } : {}),
    ...extra,
  };
}

export function buildMonitoringWsUrl(deploymentId, applicationId) {
  const token = getMonitoringToken();
  const baseHttp = API_BASE_URL || window.location.origin;
  const wsBase = baseHttp.replace(/^http/i, 'ws');
  const params = new URLSearchParams();
  if (token) params.set('token', token);
  if (applicationId) params.set('application_id', applicationId);
  return `${wsBase}/api/monitoring/ws/${encodeURIComponent(deploymentId)}?${params.toString()}`;
}

function buildUrl(path) {
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

async function parseErrorMessage(response, fallback) {
  try {
    const data = await response.json();
    if (data?.error?.message) return data.error.message;
    if (typeof data?.detail === 'string') return data.detail;
    if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
      return data.detail[0].msg;
    }
  } catch {
    // Ignore non-JSON error payloads
  }
  return `${fallback} (HTTP ${response.status})`;
}

async function requestJson(path, options = {}, fallbackError = 'Request failed') {
  const response = await fetch(buildUrl(path), {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  if (!response.ok) {
    const message = await parseErrorMessage(response, fallbackError);
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return response.json();
}

/**
 * Fetches backend service health from GET /api/health.
 */
export async function fetchHealth(signal) {
  return requestJson('/api/health', { method: 'GET', signal }, 'Health check failed');
}

export async function validateRepository({ repositoryUrl, branchName }) {
  return requestJson(
    '/api/applications/validate',
    {
      method: 'POST',
      body: JSON.stringify({
        repository_url: repositoryUrl,
        branch_name: branchName || null,
      }),
    },
    'Repository validation failed'
  );
}

export async function cloneRepository({ repositoryUrl, branchName }) {
  return requestJson(
    '/api/applications/clone',
    {
      method: 'POST',
      body: JSON.stringify({
        repository_url: repositoryUrl,
        branch_name: branchName || null,
      }),
    },
    'Repository cloning failed'
  );
}

export async function registerApplication({
  applicationId,
  applicationName,
  repositoryUrl,
  branchName,
}) {
  return requestJson(
    '/api/applications',
    {
      method: 'POST',
      body: JSON.stringify({
        application_id: applicationId,
        application_name: applicationName || null,
        repository_url: repositoryUrl,
        branch_name: branchName,
      }),
    },
    'Application registration failed'
  );
}

export async function listApplications(signal) {
  return requestJson(
    '/api/applications',
    { method: 'GET', signal },
    'Failed to load applications'
  );
}

export async function getApplicationDetails(applicationId, signal) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}`,
    { method: 'GET', signal },
    'Failed to load application details'
  );
}

export async function inspectApplication(applicationId) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/inspect`,
    { method: 'POST' },
    'Project inspection failed'
  );
}

export async function buildApplication(applicationId) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/build`,
    { method: 'POST' },
    'Application build failed'
  );
}

export async function listApplicationBuilds(applicationId, signal) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/builds`,
    { method: 'GET', signal },
    'Failed to load build history'
  );
}

export async function getBuildDetails(buildId, signal) {
  return requestJson(
    `/api/builds/${encodeURIComponent(buildId)}`,
    { method: 'GET', signal },
    'Failed to load build details'
  );
}

export async function deployApplication(applicationId, buildId = null) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/deploy`,
    {
      method: 'POST',
      body: JSON.stringify(buildId ? { build_id: buildId } : {}),
    },
    'Application deployment failed'
  );
}

export async function listApplicationDeployments(applicationId, signal) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/deployments`,
    { method: 'GET', signal },
    'Failed to load deployment history'
  );
}

export async function getDeploymentDetails(deploymentId, signal) {
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}`,
    { method: 'GET', signal },
    'Failed to load deployment details'
  );
}

export async function stopDeployment(deploymentId) {
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}/stop`,
    { method: 'POST' },
    'Failed to stop deployment'
  );
}

export async function restartDeployment(deploymentId) {
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}/restart`,
    { method: 'POST' },
    'Failed to restart deployment'
  );
}

export async function deleteDeployment(deploymentId) {
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}`,
    { method: 'DELETE' },
    'Failed to delete deployment'
  );
}

export async function getMonitoringOverview(refresh = true, signal) {
  return requestJson(
    `/api/monitoring/overview?refresh=${refresh ? 'true' : 'false'}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load monitoring overview'
  );
}

export async function getDeploymentMetrics(deploymentId, applicationId, limit = 60, signal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (applicationId) params.set('application_id', applicationId);
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}/metrics?${params.toString()}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load deployment metrics'
  );
}

export async function getDeploymentHealth(deploymentId, applicationId, signal) {
  const params = new URLSearchParams();
  if (applicationId) params.set('application_id', applicationId);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}/health${qs}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to check deployment health'
  );
}

export async function getMonitoringAlerts(paramsObj = {}, signal) {
  const params = new URLSearchParams();
  if (paramsObj.deploymentId) params.set('deployment_id', paramsObj.deploymentId);
  if (typeof paramsObj.resolved === 'boolean') params.set('resolved', String(paramsObj.resolved));
  if (paramsObj.limit) params.set('limit', String(paramsObj.limit));
  const qs = params.toString() ? `?${params.toString()}` : '';
  return requestJson(
    `/api/monitoring/alerts${qs}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load monitoring alerts'
  );
}

export async function acknowledgeMonitoringAlert(alertId) {
  return requestJson(
    `/api/monitoring/alerts/${encodeURIComponent(alertId)}/acknowledge`,
    { method: 'POST', headers: monitoringHeaders() },
    'Failed to acknowledge alert'
  );
}

export async function listSelfHealingPolicies(signal) {
  return requestJson(
    '/api/self-healing/policies',
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load recovery policies'
  );
}

export async function updateSelfHealingPolicy(deploymentId, payload) {
  return requestJson(
    `/api/self-healing/policies/${encodeURIComponent(deploymentId)}`,
    {
      method: 'PUT',
      headers: monitoringHeaders(),
      body: JSON.stringify(payload),
    },
    'Failed to update recovery policy'
  );
}

export async function listSelfHealingEvents(paramsObj = {}, signal) {
  const params = new URLSearchParams();
  if (paramsObj.deploymentId) params.set('deployment_id', paramsObj.deploymentId);
  if (paramsObj.status) params.set('status', paramsObj.status);
  if (paramsObj.limit) params.set('limit', String(paramsObj.limit));
  const qs = params.toString() ? `?${params.toString()}` : '';
  return requestJson(
    `/api/self-healing/events${qs}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load recovery history'
  );
}

export async function triggerManualRecovery(deploymentId, { action, reason }) {
  return requestJson(
    `/api/self-healing/deployments/${encodeURIComponent(deploymentId)}/recover`,
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify({ action, reason }),
    },
    'Manual recovery failed'
  );
}

export async function getDeploymentLogs(deploymentId, signal) {
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}/logs`,
    { method: 'GET', signal },
    'Failed to load deployment logs'
  );
}

export async function simulateDeploymentFault(deploymentId, faultType = 'CRASH_CONTAINER') {
  return requestJson(
    `/api/deployments/${encodeURIComponent(deploymentId)}/simulate-fault`,
    {
      method: 'POST',
      body: JSON.stringify({ fault_type: faultType }),
    },
    'Failed to simulate fault'
  );
}

export async function listApplicationVersions(applicationId, signal) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/versions`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load deployment versions'
  );
}

export async function listIncidents(paramsObj = {}, signal) {
  const params = new URLSearchParams();
  if (paramsObj.deploymentId) params.set('deployment_id', paramsObj.deploymentId);
  if (paramsObj.status) params.set('status', paramsObj.status);
  if (paramsObj.severity) params.set('severity', paramsObj.severity);
  if (paramsObj.limit) params.set('limit', String(paramsObj.limit));
  const qs = params.toString() ? `?${params.toString()}` : '';
  return requestJson(
    `/api/incidents${qs}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load incidents'
  );
}

export async function analyzeIncident(incidentId) {
  return requestJson(
    `/api/incidents/${encodeURIComponent(incidentId)}/analyze`,
    { method: 'POST', headers: monitoringHeaders() },
    'Incident analysis failed'
  );
}

export async function getIncidentAnalysis(incidentId, signal) {
  return requestJson(
    `/api/incidents/${encodeURIComponent(incidentId)}/analysis`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load incident analysis'
  );
}

export async function resolveIncident(incidentId, resolutionNotes) {
  return requestJson(
    `/api/incidents/${encodeURIComponent(incidentId)}/resolve`,
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify({ resolution_notes: resolutionNotes }),
    },
    'Failed to resolve incident'
  );
}

export async function listRollbackPolicies(signal) {
  return requestJson(
    '/api/rollback/policies',
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load rollback policies'
  );
}

export async function updateRollbackPolicy(applicationId, payload) {
  return requestJson(
    `/api/rollback/policies/${encodeURIComponent(applicationId)}`,
    {
      method: 'PUT',
      headers: monitoringHeaders(),
      body: JSON.stringify(payload),
    },
    'Failed to update rollback policy'
  );
}

export async function listRollbackEvents(limit = 100, signal) {
  return requestJson(
    `/api/rollback/events?limit=${limit}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load rollback history'
  );
}

export async function previewRollback(deploymentId, targetVersionId = null) {
  return requestJson(
    `/api/rollback/deployments/${encodeURIComponent(deploymentId)}/preview`,
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify(targetVersionId ? { target_version_id: targetVersionId } : {}),
    },
    'Rollback preview failed'
  );
}

export async function executeRollback(deploymentId, { targetVersionId = null, reason = '' } = {}) {
  return requestJson(
    `/api/rollback/deployments/${encodeURIComponent(deploymentId)}/execute`,
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify({
        ...(targetVersionId ? { target_version_id: targetVersionId } : {}),
        reason,
      }),
    },
    'Rollback execution failed'
  );
}

export async function simulateApplicationBuildFailure(
  applicationId,
  scenario = 'EACCES_NODE_MODULES'
) {
  return requestJson(
    `/api/applications/${encodeURIComponent(applicationId)}/simulate-build-failure`,
    {
      method: 'POST',
      body: JSON.stringify({ scenario }),
    },
    'Failed to simulate build failure'
  );
}

export async function listAutoFixSessions(signal) {
  return requestJson(
    '/api/auto-fix/sessions',
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load AI Auto-Fix sessions'
  );
}

export async function getAutoFixSession(sessionId, signal) {
  return requestJson(
    `/api/auto-fix/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'GET', signal, headers: monitoringHeaders() },
    'Failed to load AI Auto-Fix session'
  );
}

export async function analyzeWithAutoFix(payload) {
  return requestJson(
    '/api/auto-fix/analyze',
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify(payload),
    },
    'AI Auto-Fix analysis failed'
  );
}

export async function approveAutoFixSession(sessionId, triggerRebuild = true) {
  return requestJson(
    `/api/auto-fix/sessions/${encodeURIComponent(sessionId)}/approve`,
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify({ trigger_rebuild: triggerRebuild }),
    },
    'Failed to approve AI Auto-Fix patch'
  );
}

export async function rejectAutoFixSession(sessionId, reason = '') {
  return requestJson(
    `/api/auto-fix/sessions/${encodeURIComponent(sessionId)}/reject`,
    {
      method: 'POST',
      headers: monitoringHeaders(),
      body: JSON.stringify({ reason }),
    },
    'Failed to reject AI Auto-Fix patch'
  );
}

export function getConfiguredApiBaseUrl() {
  return API_BASE_URL || 'Relative (/api proxy)';
}
