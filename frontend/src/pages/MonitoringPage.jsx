import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import AlertsPanel from '../components/monitoring/AlertsPanel';
import DeploymentTelemetryPanel from '../components/monitoring/DeploymentTelemetryPanel';
import MonitoringOverviewCards from '../components/monitoring/MonitoringOverviewCards';
import {
  acknowledgeMonitoringAlert,
  buildMonitoringWsUrl,
  getDeploymentHealth,
  getDeploymentMetrics,
  getMonitoringAlerts,
  getMonitoringOverview,
  getMonitoringToken,
  setMonitoringToken,
} from '../services/api';

const MAX_CHART_POINTS = 60;

export default function MonitoringPage() {
  const [tokenInput, setTokenInput] = useState(() => getMonitoringToken());
  const [authRequired, setAuthRequired] = useState(false);

  const [overview, setOverview] = useState(null);
  const [selectedDeploymentId, setSelectedDeploymentId] = useState('');
  const [metrics, setMetrics] = useState([]);
  const [healthCheck, setHealthCheck] = useState(null);
  const [alerts, setAlerts] = useState([]);

  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [acknowledgingId, setAcknowledgingId] = useState(null);
  const [error, setError] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef(null);

  const loadMonitoringData = useCallback(async (signal, refreshOverview = true) => {
    setError(null);
    try {
      const [ov, alertResp] = await Promise.all([
        getMonitoringOverview(refreshOverview, signal),
        getMonitoringAlerts({ limit: 100 }, signal),
      ]);
      setAuthRequired(false);
      setOverview(ov);
      setAlerts(Array.isArray(alertResp?.items) ? alertResp.items : []);

      const items = Array.isArray(ov?.items) ? ov.items : [];
      setSelectedDeploymentId((prev) => {
        if (prev && items.some((item) => item.deployment_id === prev)) {
          return prev;
        }
        return items[0]?.deployment_id || '';
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (err.status === 401) {
        setAuthRequired(true);
        setError('Monitoring authentication required. Enter your MONITORING_API_TOKEN.');
      } else {
        setError(err.message || 'Failed to load monitoring data.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadMonitoringData(controller.signal, true);
    return () => controller.abort();
  }, [loadMonitoringData]);

  const selectedDeployment =
    overview?.items?.find((item) => item.deployment_id === selectedDeploymentId) || null;

  // Initial REST load for selected deployment metrics
  useEffect(() => {
    if (!selectedDeployment?.deployment_id || authRequired) {
      setMetrics([]);
      setHealthCheck(null);
      return undefined;
    }

    const controller = new AbortController();
    getDeploymentMetrics(
      selectedDeployment.deployment_id,
      selectedDeployment.application_id,
      MAX_CHART_POINTS,
      controller.signal
    )
      .then((res) => {
        setMetrics(Array.isArray(res?.items) ? res.items : []);
      })
      .catch((err) => {
        if (err.name !== 'AbortError' && err.status === 401) {
          setAuthRequired(true);
        }
      });

    return () => controller.abort();
  }, [selectedDeployment?.deployment_id, selectedDeployment?.application_id, authRequired]);

  // Real-time WebSocket stream with automatic REST fallback
  useEffect(() => {
    if (!selectedDeployment?.deployment_id || authRequired) {
      setWsConnected(false);
      return undefined;
    }

    let closedIntentionally = false;
    let fallbackTimer = null;

    const wsUrl = buildMonitoringWsUrl(
      selectedDeployment.deployment_id,
      selectedDeployment.application_id
    );
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'telemetry' && msg.metric) {
          setMetrics((prev) => [...prev, msg.metric].slice(-MAX_CHART_POINTS));
          if (msg.health) {
            setHealthCheck(msg.health);
          }
          // Refresh overview counts & alert history cleanly without spamming Docker
          getMonitoringAlerts({ limit: 100 })
            .then((res) => setAlerts(Array.isArray(res?.items) ? res.items : []))
            .catch(() => {});
          getMonitoringOverview(false)
            .then((ov) => setOverview(ov))
            .catch(() => {});
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = (ev) => {
      setWsConnected(false);
      if (ev.code === 4001) {
        setAuthRequired(true);
        return;
      }
      if (!closedIntentionally) {
        fallbackTimer = window.setInterval(() => {
          loadMonitoringData(undefined, true);
        }, 10000);
      }
    };

    ws.onerror = () => {
      setWsConnected(false);
    };

    return () => {
      closedIntentionally = true;
      if (fallbackTimer) window.clearInterval(fallbackTimer);
      if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) {
        wsRef.current.close();
      }
      setWsConnected(false);
    };
  }, [
    selectedDeployment?.deployment_id,
    selectedDeployment?.application_id,
    authRequired,
    loadMonitoringData,
  ]);

  async function handleSaveToken(event) {
    event.preventDefault();
    setMonitoringToken(tokenInput);
    setLoading(true);
    await loadMonitoringData(undefined, true);
  }

  async function handleProbeHealth() {
    if (!selectedDeployment) return;
    setProbing(true);
    try {
      const hc = await getDeploymentHealth(
        selectedDeployment.deployment_id,
        selectedDeployment.application_id
      );
      setHealthCheck(hc);
      const [metricRes, alertRes, ovRes] = await Promise.all([
        getDeploymentMetrics(
          selectedDeployment.deployment_id,
          selectedDeployment.application_id,
          MAX_CHART_POINTS
        ),
        getMonitoringAlerts({ limit: 100 }),
        getMonitoringOverview(false),
      ]);
      setMetrics(Array.isArray(metricRes?.items) ? metricRes.items : []);
      setAlerts(Array.isArray(alertRes?.items) ? alertRes.items : []);
      setOverview(ovRes);
    } catch (err) {
      setError(err.message || 'Health probe failed.');
    } finally {
      setProbing(false);
    }
  }

  async function handleAcknowledgeAlert(alertId) {
    setAcknowledgingId(alertId);
    try {
      await acknowledgeMonitoringAlert(alertId);
      const alertResp = await getMonitoringAlerts({ limit: 100 });
      setAlerts(Array.isArray(alertResp?.items) ? alertResp.items : []);
    } catch (err) {
      setError(err.message || 'Unable to acknowledge alert.');
    } finally {
      setAcknowledgingId(null);
    }
  }

  if (authRequired) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader
          title="Monitoring Authentication Required"
          description="Provide your configured MONITORING_API_TOKEN to access container telemetry and WebSocket streams."
          action={<StatusBadge variant="accent" label="Protected" showDot={false} />}
        />
        <CardContent>
          <form onSubmit={handleSaveToken} className="space-y-4">
            <div>
              <label
                htmlFor="monitoring-token"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Monitoring API Token
              </label>
              <input
                id="monitoring-token"
                type="password"
                required
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Enter MONITORING_API_TOKEN"
                className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
            {error && <p className="text-xs text-rose-300">{error}</p>}
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              <KeyRound className="h-4 w-4" />
              <span>Authenticate & Connect</span>
            </button>
          </form>
        </CardContent>
      </Card>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
        <span>Loading real-time monitoring telemetry...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Overview Cards */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Fleet Health Overview</h2>
            <p className="text-xs text-slate-400">
              Real-time Docker container statistics and application HTTP health intelligence.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {overview?.items?.length > 0 && (
              <select
                aria-label="Select deployed application"
                value={selectedDeploymentId}
                onChange={(e) => setSelectedDeploymentId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-surface-900 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              >
                {overview.items.map((item) => (
                  <option key={item.deployment_id} value={item.deployment_id}>
                    {item.application_name} ({item.deployment_id.slice(0, 8)}) — {item.health_classification}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => loadMonitoringData(undefined, true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-900 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <MonitoringOverviewCards overview={overview} />
      </div>

      {(!overview?.items || overview.items.length === 0) ? (
        <EmptyState
          icon={Activity}
          stageLabel="No Deployments"
          title="No Deployed Containers to Monitor"
          description="Deploy an application from the Applications page to stream live CPU, memory, network I/O, and HTTP health metrics."
        />
      ) : (
        <DeploymentTelemetryPanel
          deployment={selectedDeployment}
          metrics={metrics}
          healthCheck={healthCheck}
          wsConnected={wsConnected}
          onProbeHealth={handleProbeHealth}
          probing={probing}
        />
      )}

      <AlertsPanel
        alerts={alerts}
        acknowledgingId={acknowledgingId}
        onAcknowledge={handleAcknowledgeAlert}
      />
    </div>
  );
}
