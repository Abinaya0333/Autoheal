const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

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

export function getConfiguredApiBaseUrl() {
  return API_BASE_URL || 'Relative (/api proxy)';
}
