import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
  RotateCw,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import {
  deleteDeployment,
  getDeploymentLogs,
  listApplicationDeployments,
  listApplications,
  restartDeployment,
  simulateDeploymentFault,
  stopDeployment,
} from '../services/api';

const STATUS_BADGE = {
  RUNNING: { variant: 'healthy', label: 'RUNNING' },
  STOPPED: { variant: 'neutral', label: 'STOPPED' },
  FAILED: { variant: 'offline', label: 'FAILED' },
  DEPLOYING: { variant: 'checking', label: 'DEPLOYING' },
  PENDING: { variant: 'neutral', label: 'PENDING' },
};

export default function DeploymentsPage({ onToast }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [logsTarget, setLogsTarget] = useState(null);
  const [logsLines, setLogsLines] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const loadAll = useCallback(async (signal) => {
    setLoading(true);
    setError(null);
    try {
      const appData = await listApplications(signal);
      const apps = Array.isArray(appData?.items) ? appData.items : [];
      const deploymentGroups = await Promise.all(
        apps.map(async (app) => {
          const depData = await listApplicationDeployments(app.id, signal);
          const items = Array.isArray(depData?.items) ? depData.items : [];
          return items.map((dep) => ({ ...dep, application_name: app.application_name }));
        })
      );
      const flat = deploymentGroups
        .flat()
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      setRows(flat);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err.message || 'Unable to fetch deployments.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  async function handleAction(actionFn, deploymentId, label) {
    setBusyId(deploymentId);
    setError(null);
    try {
      await actionFn(deploymentId);
      await loadAll();
      onToast?.({
        type: 'success',
        title: `Deployment ${label}`,
        message: `Operation completed for ${deploymentId.slice(0, 8)}.`,
      });
    } catch (err) {
      setError(err.message || 'Deployment operation failed.');
      onToast?.({
        type: 'error',
        title: `${label} Failed`,
        message: err.message || 'Deployment operation failed.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSimulateFault(dep) {
    setBusyId(dep.deployment_id);
    try {
      const res = await simulateDeploymentFault(dep.deployment_id, 'CRASH_CONTAINER');
      await loadAll();
      onToast?.({
        type: 'success',
        title: 'Crash Fault Injected',
        message: res?.incident
          ? `Incident ${res.incident.incident_id.slice(0, 8)} opened for ${dep.application_name}.`
          : `Simulated container failure for ${dep.application_name}.`,
      });
    } catch (err) {
      onToast?.({
        type: 'error',
        title: 'Fault Simulation Failed',
        message: err.message || 'Unable to simulate fault.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenLogs(dep) {
    setLogsTarget(dep);
    setLoadingLogs(true);
    try {
      const res = await getDeploymentLogs(dep.deployment_id);
      setLogsLines(Array.isArray(res?.lines) ? res.lines : []);
    } catch (err) {
      setLogsLines([`Error loading logs: ${err.message}`]);
    } finally {
      setLoadingLogs(false);
    }
  }

  async function handleConfirm() {
    if (!confirmAction) return;
    const { type, deploymentId } = confirmAction;
    setConfirmAction(null);
    if (type === 'stop') {
      await handleAction(stopDeployment, deploymentId, 'Stopped');
    } else if (type === 'delete') {
      await handleAction(deleteDeployment, deploymentId, 'Removed');
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Runtime Deployments"
          description="Live container deployments, runtime logs, fault testing, and lifecycle controls across all applications."
          action={
            <button
              type="button"
              onClick={() => loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          }
        />
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span>Loading deployments...</span>
            </div>
          ) : error ? (
            <div className="p-5">
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
                {error}
              </div>
            </div>
          ) : rows.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={Rocket}
                stageLabel="No Deployments Yet"
                title="No Active or Historical Deployments"
                description="Open the Applications page to inspect, build, and deploy a registered repository into an isolated container."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-800/80 bg-surface-950/60 text-xs uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-5 py-3 font-medium">Application</th>
                    <th className="px-5 py-3 font-medium">Container</th>
                    <th className="px-5 py-3 font-medium">Port</th>
                    <th className="px-5 py-3 font-medium">Status</th>
                    <th className="px-5 py-3 font-medium">Access URL</th>
                    <th className="px-5 py-3 text-right font-medium">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {rows.map((dep) => {
                    const badge = STATUS_BADGE[dep.deployment_status] || STATUS_BADGE.PENDING;
                    const isBusy = busyId === dep.deployment_id;
                    return (
                      <tr key={dep.deployment_id} className="hover:bg-surface-850/50">
                        <td className="px-5 py-3.5 font-medium text-slate-100">
                          {dep.application_name}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-slate-300">
                          {dep.container_id ? dep.container_id.slice(0, 12) : '—'}
                        </td>
                        <td className="px-5 py-3.5 font-mono tabular-nums text-xs text-slate-300">
                          {dep.assigned_port || '—'}
                        </td>
                        <td className="px-5 py-3.5">
                          <StatusBadge variant={badge.variant} label={badge.label} />
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs">
                          {dep.deployment_status === 'RUNNING' && dep.application_url ? (
                            <a
                              href={dep.application_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200"
                            >
                              <span>Open App</span>
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : (
                            <span className="text-slate-500">Unavailable</span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenLogs(dep)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-surface-950 px-2.5 py-1 text-xs text-slate-200 hover:border-slate-600"
                            >
                              <Terminal className="h-3 w-3 text-indigo-400" />
                              <span>Logs</span>
                            </button>

                            {dep.deployment_status === 'RUNNING' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleSimulateFault(dep)}
                                  disabled={isBusy}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                                >
                                  <AlertTriangle className="h-3 w-3" />
                                  <span>Crash Test</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmAction({ type: 'stop', deploymentId: dep.deployment_id })
                                  }
                                  disabled={isBusy}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                                >
                                  <Square className="h-3 w-3" />
                                  <span>Stop</span>
                                </button>
                              </>
                            )}

                            {['RUNNING', 'STOPPED', 'FAILED'].includes(dep.deployment_status) && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleAction(restartDeployment, dep.deployment_id, 'Restarted')
                                }
                                disabled={isBusy}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-surface-950 px-2.5 py-1 text-xs text-slate-200 hover:border-slate-600 disabled:opacity-50"
                              >
                                <RotateCw className={`h-3 w-3 ${isBusy ? 'animate-spin' : ''}`} />
                                <span>Restart</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setConfirmAction({ type: 'delete', deploymentId: dep.deployment_id })
                              }
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>Remove</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {logsTarget && (
        <Card>
          <CardHeader
            title={`Container Logs — ${logsTarget.application_name}`}
            description={`${logsTarget.container_name} (${logsTarget.deployment_id})`}
            action={
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleOpenLogs(logsTarget)}
                  disabled={loadingLogs}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-surface-950 px-2.5 py-1 text-xs text-slate-300 hover:text-white"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingLogs ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLogsTarget(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  aria-label="Close deployment logs"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            }
          />
          <CardContent>
            <pre className="max-h-60 overflow-auto rounded-lg border border-slate-800 bg-black/50 p-3.5 font-mono text-xs leading-relaxed text-slate-300">
              {logsLines.length > 0 ? logsLines.join('\n') : 'No runtime log output available.'}
            </pre>
          </CardContent>
        </Card>
      )}

      <ConfirmModal
        open={Boolean(confirmAction)}
        tone={confirmAction?.type === 'delete' ? 'danger' : 'accent'}
        title={confirmAction?.type === 'delete' ? 'Remove Deployment' : 'Stop Running Container'}
        description={
          confirmAction?.type === 'delete'
            ? `Permanently delete deployment ${confirmAction.deploymentId.slice(0, 8)} and clean up its runtime metrics and policies?`
            : `Stop container ${confirmAction?.deploymentId?.slice(0, 8)}? Traffic to its proxy URL will return 503 until restarted.`
        }
        confirmLabel={confirmAction?.type === 'delete' ? 'Remove' : 'Stop'}
        busy={Boolean(busyId)}
        onConfirm={handleConfirm}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
