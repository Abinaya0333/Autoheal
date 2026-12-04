import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Container,
  ExternalLink,
  Globe,
  History,
  Loader2,
  Play,
  RefreshCw,
  Rocket,
  RotateCw,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { getDeploymentLogs, simulateDeploymentFault } from '../services/api';
import { Card, CardContent, CardHeader } from './Card';
import ConfirmModal from './ConfirmModal';
import StatusBadge from './StatusBadge';

const DEPLOYMENT_BADGE_MAP = {
  RUNNING: { variant: 'healthy', label: 'RUNNING' },
  STOPPED: { variant: 'neutral', label: 'STOPPED' },
  FAILED: { variant: 'offline', label: 'FAILED' },
  DEPLOYING: { variant: 'checking', label: 'DEPLOYING' },
  PENDING: { variant: 'neutral', label: 'PENDING' },
};

function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : date.toLocaleString();
}

export default function ApplicationDeployPanel({
  application,
  latestBuild,
  deployments,
  selectedDeployment,
  loadingDeployments,
  deploymentsError,
  deploying,
  actionInFlightId,
  deployError,
  onDeploy,
  onStop,
  onRestart,
  onDelete,
  onRefreshDeployments,
  onSelectDeployment,
  onToast,
}) {
  const [logs, setLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [faultType, setFaultType] = useState('CRASH_CONTAINER');
  const [simulating, setSimulating] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null);

  const activeDeployment = selectedDeployment || deployments[0] || null;
  const activeDeploymentId = activeDeployment?.deployment_id || null;

  useEffect(() => {
    if (!activeDeploymentId) {
      setLogs([]);
      return undefined;
    }
    const controller = new AbortController();
    setLoadingLogs(true);
    getDeploymentLogs(activeDeploymentId, controller.signal)
      .then((res) => setLogs(Array.isArray(res?.lines) ? res.lines : []))
      .catch((err) => {
        if (err.name !== 'AbortError') setLogs([]);
      })
      .finally(() => setLoadingLogs(false));
    return () => controller.abort();
  }, [activeDeploymentId, activeDeployment?.deployment_status]);

  if (!application) return null;

  const activeBadge = activeDeployment
    ? DEPLOYMENT_BADGE_MAP[activeDeployment.deployment_status] || DEPLOYMENT_BADGE_MAP.PENDING
    : null;

  const hasRunningDeployment = deployments.some((d) =>
    ['PENDING', 'DEPLOYING', 'RUNNING'].includes(d.deployment_status)
  );
  const canDeploy = !deploying && !hasRunningDeployment;

  async function handleRefreshLogs() {
    if (!activeDeploymentId) return;
    setLoadingLogs(true);
    try {
      const res = await getDeploymentLogs(activeDeploymentId);
      setLogs(Array.isArray(res?.lines) ? res.lines : []);
    } catch {
      // ignore transient error
    } finally {
      setLoadingLogs(false);
    }
  }

  async function handleSimulateFault() {
    if (!activeDeploymentId) return;
    setSimulating(true);
    try {
      const res = await simulateDeploymentFault(activeDeploymentId, faultType);
      await onRefreshDeployments(application.id);
      await handleRefreshLogs();
      onToast?.({
        type: 'success',
        title: 'Controlled Fault Injected',
        message: res?.incident
          ? `Simulated ${faultType} and created incident ${res.incident.incident_id.slice(0, 8)}.`
          : `Simulated ${faultType} on deployment.`,
      });
    } catch (err) {
      onToast?.({
        type: 'error',
        title: 'Fault Simulation Failed',
        message: err.message || 'Unable to inject controlled fault.',
      });
    } finally {
      setSimulating(false);
    }
  }

  async function handleConfirmedLifecycle() {
    if (!confirmAction) return;
    const { type, deploymentId } = confirmAction;
    setConfirmAction(null);
    if (type === 'stop') {
      await onStop(deploymentId);
    } else if (type === 'delete') {
      await onDelete(deploymentId);
    }
  }

  return (
    <>
    <Card>
      <CardHeader
        title={`Deployment & Runtime — ${application.application_name}`}
        description="Manage isolated non-root container deployments, runtime logs, localhost ports, and access URLs."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onDeploy(application.id, latestBuild?.build_status === 'SUCCESS' ? latestBuild.build_id : null)}
              disabled={!canDeploy}
              title={
                hasRunningDeployment
                  ? 'Stop the active deployment before launching a new one'
                  : 'Deploy the latest successful build'
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deploying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Rocket className="h-3.5 w-3.5" />
              )}
              <span>{deploying ? 'Deploying...' : 'Deploy Application'}</span>
            </button>
          </div>
        }
      />

      <CardContent className="space-y-6">
        {/* Runtime Summary Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wider text-slate-400">
              <span>Deployment Status</span>
              {activeBadge && (
                <StatusBadge variant={activeBadge.variant} label={activeBadge.label} />
              )}
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-slate-100">
              {activeDeployment ? activeDeployment.deployment_status : 'NOT DEPLOYED'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {activeDeployment
                ? `Updated: ${formatTimestamp(activeDeployment.stopped_at || activeDeployment.started_at || activeDeployment.created_at)}`
                : 'Build and deploy to launch a container'}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <Container className="h-3.5 w-3.5 text-indigo-400" />
              <span>Container Info</span>
            </div>
            <p className="mt-2 truncate font-mono text-xs font-semibold text-slate-100" title={activeDeployment?.container_name || ''}>
              {activeDeployment?.container_name || '—'}
            </p>
            <p className="mt-1 truncate font-mono text-[11px] text-slate-400" title={activeDeployment?.container_id || ''}>
              ID: {activeDeployment?.container_id ? activeDeployment.container_id.slice(0, 12) : '—'}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <Globe className="h-3.5 w-3.5 text-indigo-400" />
              <span>Assigned Port</span>
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-slate-100">
              {activeDeployment?.assigned_port ? `127.0.0.1:${activeDeployment.assigned_port}` : '—'}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Internal container port 8080
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <ExternalLink className="h-3.5 w-3.5 text-indigo-400" />
              <span>Application URL</span>
            </div>
            {activeDeployment?.deployment_status === 'RUNNING' && activeDeployment?.application_url ? (
              <a
                href={activeDeployment.application_url}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex max-w-full items-center gap-1.5 font-mono text-xs font-semibold text-emerald-300 hover:text-emerald-200"
              >
                <span className="truncate">{activeDeployment.application_url}</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
            ) : (
              <p className="mt-2 font-mono text-xs text-slate-500">
                {activeDeployment?.deployment_status === 'STOPPED'
                  ? 'Unavailable (Stopped)'
                  : 'Not accessible yet'}
              </p>
            )}
            <p className="mt-1 text-[11px] text-slate-400">
              Proxied gateway route
            </p>
          </div>
        </div>

        {/* Lifecycle & Fault Testing Controls */}
        {activeDeployment && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-surface-950/60 px-4 py-3">
            <div className="text-xs text-slate-400">
              Selected Deployment:{' '}
              <span className="font-mono text-slate-200">{activeDeployment.deployment_id}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeDeployment.deployment_status === 'STOPPED' && (
                <button
                  type="button"
                  onClick={() => onRestart(activeDeployment.deployment_id)}
                  disabled={actionInFlightId === activeDeployment.deployment_id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Start</span>
                </button>
              )}

              {activeDeployment.deployment_status === 'RUNNING' && (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmAction({ type: 'stop', deploymentId: activeDeployment.deployment_id })
                  }
                  disabled={actionInFlightId === activeDeployment.deployment_id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Stop</span>
                </button>
              )}

              {['RUNNING', 'STOPPED', 'FAILED'].includes(activeDeployment.deployment_status) && (
                <button
                  type="button"
                  onClick={() => onRestart(activeDeployment.deployment_id)}
                  disabled={actionInFlightId === activeDeployment.deployment_id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600 hover:text-white disabled:opacity-50"
                >
                  <RotateCw
                    className={`h-3.5 w-3.5 ${
                      actionInFlightId === activeDeployment.deployment_id ? 'animate-spin' : ''
                    }`}
                  />
                  <span>Restart</span>
                </button>
              )}

              <div className="flex items-center gap-1.5 border-l border-slate-800 pl-2">
                <select
                  aria-label="Fault simulation scenario"
                  value={faultType}
                  onChange={(e) => setFaultType(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-surface-900 px-2 py-1.5 text-[11px] text-slate-200 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="CRASH_CONTAINER">Crash Container</option>
                  <option value="HIGH_CPU">High CPU Spike</option>
                  <option value="HIGH_MEMORY">High Memory Pressure</option>
                  <option value="HTTP_502">HTTP 502 Probe</option>
                </select>
                <button
                  type="button"
                  onClick={handleSimulateFault}
                  disabled={simulating}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>{simulating ? 'Injecting...' : 'Simulate Fault'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  setConfirmAction({ type: 'delete', deploymentId: activeDeployment.deployment_id })
                }
                disabled={actionInFlightId === activeDeployment.deployment_id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove</span>
              </button>
            </div>
          </div>
        )}

        {/* Runtime Deployment Logs */}
        {activeDeployment && (
          <div className="space-y-2 rounded-lg border border-slate-800 bg-surface-950/80 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Terminal className="h-3.5 w-3.5 text-indigo-400" />
                <span>Container Runtime Logs</span>
              </div>
              <button
                type="button"
                onClick={handleRefreshLogs}
                disabled={loadingLogs}
                className="inline-flex items-center gap-1 rounded border border-slate-800 bg-surface-900 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white"
              >
                <RefreshCw className={`h-3 w-3 ${loadingLogs ? 'animate-spin' : ''}`} />
                <span>Refresh Logs</span>
              </button>
            </div>
            <pre className="max-h-40 overflow-auto rounded border border-slate-800/80 bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {logs.length > 0 ? logs.join('\n') : 'No runtime log lines recorded yet.'}
            </pre>
          </div>
        )}

        {/* Deployment Error Information */}
        {deployError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
            <strong className="font-semibold">Deployment Request Error:</strong> {deployError}
          </div>
        )}

        {activeDeployment?.deployment_status === 'FAILED' && (
          <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                Deployment Failed ({activeDeployment.deployment_id})
              </p>
              <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap rounded border border-rose-500/20 bg-surface-950/80 p-2.5 font-mono text-[11px] text-rose-200">
                {activeDeployment.deployment_error_summary || 'Deployment failed without error details.'}
              </pre>
            </div>
          </div>
        )}

        {/* Deployment History Table */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <History className="h-3.5 w-3.5 text-indigo-400" />
              <span>Deployment History</span>
            </div>
            <button
              type="button"
              onClick={() => onRefreshDeployments(application.id)}
              disabled={loadingDeployments}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loadingDeployments ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {loadingDeployments ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              <span>Loading deployments...</span>
            </div>
          ) : deploymentsError ? (
            <p className="text-xs text-rose-300">{deploymentsError}</p>
          ) : deployments.length === 0 ? (
            <p className="rounded-lg border border-slate-800/80 bg-surface-950/50 px-4 py-3 text-xs text-slate-400">
              No deployments recorded for this application yet.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-800/80">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800/80 bg-surface-950/70 uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Deployment ID</th>
                    <th className="px-4 py-2.5 font-medium">Container</th>
                    <th className="px-4 py-2.5 font-medium">Port</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Started</th>
                    <th className="px-4 py-2.5 font-medium">Stopped</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {deployments.map((item) => {
                    const badge =
                      DEPLOYMENT_BADGE_MAP[item.deployment_status] || DEPLOYMENT_BADGE_MAP.PENDING;
                    const isSelected = activeDeployment?.deployment_id === item.deployment_id;
                    return (
                      <tr
                        key={item.deployment_id}
                        onClick={() => onSelectDeployment(item.deployment_id)}
                        className={`cursor-pointer transition-colors hover:bg-surface-850/60 ${
                          isSelected ? 'bg-indigo-500/5' : ''
                        }`}
                      >
                        <td className="px-4 py-2.5 font-mono text-slate-200">
                          {item.deployment_id.slice(0, 8)}...
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">
                          {item.container_id ? item.container_id.slice(0, 12) : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">
                          {item.assigned_port || '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge variant={badge.variant} label={badge.label} />
                        </td>
                        <td className="px-4 py-2.5 text-slate-400">
                          {formatTimestamp(item.started_at)}
                        </td>
                        <td className="px-4 py-2.5 text-slate-400">
                          {formatTimestamp(item.stopped_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </CardContent>
    </Card>

    <ConfirmModal
      open={Boolean(confirmAction)}
      tone={confirmAction?.type === 'delete' ? 'danger' : 'accent'}
      title={confirmAction?.type === 'delete' ? 'Remove Deployment Container' : 'Stop Running Deployment'}
      description={
        confirmAction?.type === 'delete'
          ? `Permanently stop and delete deployment ${confirmAction.deploymentId.slice(0, 8)} along with its telemetry and policy records?`
          : `Stop running container ${confirmAction?.deploymentId?.slice(0, 8)}? Application traffic via /apps/${confirmAction?.deploymentId} will return 503 until restarted.`
      }
      confirmLabel={confirmAction?.type === 'delete' ? 'Remove Deployment' : 'Stop Container'}
      busy={Boolean(actionInFlightId)}
      onConfirm={handleConfirmedLifecycle}
      onCancel={() => setConfirmAction(null)}
    />
    </>
  );
}
