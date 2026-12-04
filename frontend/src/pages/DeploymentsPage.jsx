import { useCallback, useEffect, useState } from 'react';
import {
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
  RotateCw,
  Square,
  Trash2,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import {
  deleteDeployment,
  listApplicationDeployments,
  listApplications,
  restartDeployment,
  stopDeployment,
} from '../services/api';

const STATUS_BADGE = {
  RUNNING: { variant: 'healthy', label: 'RUNNING' },
  STOPPED: { variant: 'neutral', label: 'STOPPED' },
  FAILED: { variant: 'offline', label: 'FAILED' },
  DEPLOYING: { variant: 'checking', label: 'DEPLOYING' },
  PENDING: { variant: 'neutral', label: 'PENDING' },
};

export default function DeploymentsPage() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);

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
      const flat = deploymentGroups.flat().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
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

  async function handleAction(actionFn, deploymentId) {
    setBusyId(deploymentId);
    setError(null);
    try {
      await actionFn(deploymentId);
      await loadAll();
    } catch (err) {
      setError(err.message || 'Deployment operation failed.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Runtime Deployments"
        description="Live container deployments across all registered AutoHealCloud applications."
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
              stageLabel="Stage 3 Ready"
              title="No Active or Historical Deployments"
              description="Open the Applications page to inspect, build, and deploy a registered repository into an isolated Docker container."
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
                      <td className="px-5 py-3.5 font-mono text-xs text-slate-300">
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
                        <div className="inline-flex items-center gap-1.5">
                          {dep.deployment_status === 'RUNNING' && (
                            <button
                              type="button"
                              onClick={() => handleAction(stopDeployment, dep.deployment_id)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                            >
                              <Square className="h-3 w-3" />
                              <span>Stop</span>
                            </button>
                          )}
                          {['RUNNING', 'STOPPED'].includes(dep.deployment_status) && (
                            <button
                              type="button"
                              onClick={() => handleAction(restartDeployment, dep.deployment_id)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-surface-950 px-2.5 py-1 text-xs text-slate-200 hover:border-slate-600 disabled:opacity-50"
                            >
                              <RotateCw className={`h-3 w-3 ${isBusy ? 'animate-spin' : ''}`} />
                              <span>Restart</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleAction(deleteDeployment, dep.deployment_id)}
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
  );
}
