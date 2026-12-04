const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

/**
 * Fetches backend service health from GET /api/health.
 * Falls back to relative /api/health when VITE_API_BASE_URL is unset.
 */
export async function fetchHealth(signal) {
  const endpoint = API_BASE_URL ? `${API_BASE_URL}/api/health` : '/api/health';
  const response = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }

  return response.json();
}

export function getConfiguredApiBaseUrl() {
  return API_BASE_URL || 'Relative (/api proxy)';
}
