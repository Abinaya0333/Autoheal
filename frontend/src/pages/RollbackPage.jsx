import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import {
  executeRollback,
  getMonitoringToken,
  listApplicationDeployments,
  listApplications,
  listApplicationVersions,
  listRollbackEvents,
  listRollbackPolicies,
  previewRollback,
  setMonitoringToken,
  updateRollbackPolicy,
} from '../services/api';

function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : date.toLocaleString();
}

export default function RollbackPage({ onToast }) {
  const [tokenInput, setTokenInput] = useState(() => getMonitoringToken());
  const [authRequired, setAuthRequired] = useState(false);

  const [applications, setApplications] = useState([]);
  const [selectedAppId, setSelectedAppId] = useState('');
  const [deployments, setDeployments] = useState([]);
  const [versions, setVersions] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [events, setEvents] = useState([]);

  const [policyDraft, setPolicyDraft] = useState({
    enabled: true,
    auto_rollback_enabled: false,
    require_verified_healthy: true,
    max_rollback_depth: 5,
  });

  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [previewingId, setPreviewingId] = useState(null);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState(null);

  const [previewData, setPreviewData] = useState(null);
  const [rollbackReason, setRollbackReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const loadBase = useCallback(async (signal) => {
    setError(null);
    try {
      const [appResp, polResp, evResp] = await Promise.all([
        listApplications(signal),
        listRollbackPolicies(signal),
        listRollbackEvents(100, signal),
      ]);
      setAuthRequired(false);
      const appItems = Array.isArray(appResp?.items) ? appResp.items : [];
      setApplications(appItems);
      const polItems = Array.isArray(polResp?.items) ? polResp.items : [];
      setPolicies(polItems);
      setEvents(Array.isArray(evResp?.items) ? evResp.items : []);

      setSelectedAppId((prev) => {
        if (prev && appItems.some((a) => a.id === prev)) return prev;
        return appItems[0]?.id || '';
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (err.status === 401) {
        setAuthRequired(true);
        setError('Authentication required. Enter your MONITORING_API_TOKEN.');
      } else {
        setError(err.message || 'Unable to load rollback management data.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAppContext = useCallback(
    async (appId, signal) => {
      if (!appId || authRequired) {
        setVersions([]);
        setDeployments([]);
        return;
      }
      try {
        const [verResp, depResp] = await Promise.all([
          listApplicationVersions(appId, signal),
          listApplicationDeployments(appId, signal),
        ]);
        setVersions(Array.isArray(verResp?.items) ? verResp.items : []);
        setDeployments(Array.isArray(depResp?.items) ? depResp.items : []);
      } catch (err) {
        if (err.name === 'AbortError') return;
        if (err.status === 401) {
          setAuthRequired(true);
        } else {
          setError(err.message || 'Failed to load application versions.');
        }
      }
    },
    [authRequired]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadBase(controller.signal);
    return () => controller.abort();
  }, [loadBase]);

  useEffect(() => {
    if (!selectedAppId || authRequired) return undefined;
    const controller = new AbortController();
    loadAppContext(selectedAppId, controller.signal);
    const matchingPolicy = policies.find((p) => p.application_id === selectedAppId);
    if (matchingPolicy) {
      setPolicyDraft({
        enabled: matchingPolicy.enabled,
        auto_rollback_enabled: matchingPolicy.auto_rollback_enabled,
        require_verified_healthy: matchingPolicy.require_verified_healthy,
        max_rollback_depth: matchingPolicy.max_rollback_depth,
      });
    }
    return () => controller.abort();
  }, [selectedAppId, authRequired, policies, loadAppContext]);

  async function handleSaveToken(event) {
    event.preventDefault();
    setMonitoringToken(tokenInput);
    setLoading(true);
    await loadBase();
  }

  async function handleSavePolicy(event) {
    event.preventDefault();
    if (!selectedAppId) return;
    setSavingPolicy(true);
    setError(null);
    try {
      await updateRollbackPolicy(selectedAppId, {
        ...policyDraft,
        max_rollback_depth: Number(policyDraft.max_rollback_depth),
      });
      await loadBase();
      onToast?.({
        type: 'success',
        title: 'Rollback Policy Saved',
        message: 'Application rollback guardrails updated.',
      });
    } catch (err) {
      setError(err.message || 'Failed to save rollback policy.');
      onToast?.({
        type: 'error',
        title: 'Policy Save Failed',
        message: err.message || 'Failed to save rollback policy.',
      });
    } finally {
      setSavingPolicy(false);
    }
  }

  const activeDeployment =
    deployments.find((d) => ['RUNNING', 'FAILED', 'STOPPED'].includes(d.deployment_status)) ||
    deployments[0] ||
    null;

  async function handlePreview(versionId = null) {
    if (!activeDeployment) {
      onToast?.({
        type: 'error',
        title: 'No Deployment Found',
        message: 'Deploy this application first before previewing a rollback.',
      });
      return;
    }
    setPreviewingId(versionId || 'latest');
    setError(null);
    try {
      const preview = await previewRollback(activeDeployment.deployment_id, versionId);
      setPreviewData(preview);
    } catch (err) {
      setError(err.message || 'Rollback preview failed.');
      onToast?.({
        type: 'error',
        title: 'Preview Failed',
        message: err.message || 'Rollback preview failed.',
      });
    } finally {
      setPreviewingId(null);
    }
  }

  async function handleExecuteConfirmed() {
    if (!previewData?.deployment_id || !previewData?.target_version?.version_id) return;
    setExecuting(true);
    setError(null);
    try {
      const result = await executeRollback(previewData.deployment_id, {
        targetVersionId: previewData.target_version.version_id,
        reason: rollbackReason.trim() || 'Operator-initiated safe rollback from dashboard.',
      });
      setConfirmOpen(false);
      setPreviewData(null);
      setRollbackReason('');
      await Promise.all([loadBase(), loadAppContext(selectedAppId)]);
      onToast?.({
        type: result.status === 'ROLLED_BACK' ? 'success' : 'error',
        title:
          result.status === 'ROLLED_BACK' ? 'Rollback Verified Healthy' : 'Rollback Verification Failed',
        message: `Promoted v${result.to_version_number} (${result.verification_result}).`,
      });
    } catch (err) {
      setError(err.message || 'Rollback execution failed.');
      onToast?.({
        type: 'error',
        title: 'Rollback Failed',
        message: err.message || 'Rollback execution failed.',
      });
    } finally {
      setExecuting(false);
    }
  }

  if (authRequired) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader
          title="Rollback Management Authentication"
          description="Provide your configured MONITORING_API_TOKEN to inspect versions and execute rollbacks."
          action={<StatusBadge variant="accent" label="Protected" showDot={false} />}
        />
        <CardContent>
          <form onSubmit={handleSaveToken} className="space-y-4">
            <div>
              <label
                htmlFor="rb-token"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Monitoring API Token
              </label>
              <input
                id="rb-token"
                type="password"
                required
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Enter MONITORING_API_TOKEN"
                className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            {error && <p className="text-xs text-rose-300">{error}</p>}
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              <KeyRound className="h-4 w-4" />
              <span>Authenticate</span>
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
        <span>Loading deployment versions and rollback policies...</span>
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

      {/* Header & Application Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Rollback & Version Control</h2>
          <p className="text-xs text-slate-400">
            Preview eligible prior builds, enforce verified-healthy guardrails, and roll back safely.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {applications.length > 0 && (
            <select
              aria-label="Select application for rollback"
              value={selectedAppId}
              onChange={(e) => {
                setSelectedAppId(e.target.value);
                setPreviewData(null);
              }}
              className="rounded-lg border border-slate-700 bg-surface-900 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              {applications.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.application_name} ({app.branch_name})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => {
              loadBase();
              loadAppContext(selectedAppId);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-900 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Versions Table + Policy Form */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Deployment Version History"
            description="Immutable image tags and digests tracked for this application."
            action={
              activeDeployment && (
                <button
                  type="button"
                  onClick={() => handlePreview(null)}
                  disabled={previewingId !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>Preview Latest Safe Rollback</span>
                </button>
              )
            }
          />
          <CardContent className="p-0">
            {versions.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  icon={RotateCcw}
                  stageLabel="No Versions Yet"
                  title="No Recorded Versions"
                  description="Build and deploy this application to generate versioned immutable image snapshots."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800/80 bg-surface-950/60 uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Version</th>
                      <th className="px-4 py-2.5 font-medium">Image Tag</th>
                      <th className="px-4 py-2.5 font-medium">Digest</th>
                      <th className="px-4 py-2.5 font-medium">Health Gate</th>
                      <th className="px-4 py-2.5 font-medium">State</th>
                      <th className="px-4 py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {versions.map((ver) => (
                      <tr key={ver.version_id} className="hover:bg-surface-850/50">
                        <td className="px-4 py-3 font-mono font-semibold text-slate-100">
                          v{ver.version_number}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-300">{ver.image_tag}</td>
                        <td
                          className="px-4 py-3 font-mono text-slate-400"
                          title={ver.image_digest}
                        >
                          {ver.image_digest ? `${ver.image_digest.slice(0, 18)}...` : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            variant={ver.verified_healthy ? 'healthy' : 'offline'}
                            label={ver.verified_healthy ? 'Verified' : 'Unverified'}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge
                            variant={ver.is_active ? 'accent' : 'neutral'}
                            label={ver.is_active ? 'ACTIVE' : 'ARCHIVED'}
                            showDot={false}
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {ver.is_active ? (
                            <span className="font-mono text-[11px] text-slate-500">Current</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handlePreview(ver.version_id)}
                              disabled={previewingId === ver.version_id || !activeDeployment}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Preview Rollback</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Policy Settings */}
        <Card>
          <CardHeader
            title="Rollback Policy"
            description="Safety rules enforced before executing any rollback."
            action={<ShieldCheck className="h-4 w-4 text-emerald-400" />}
          />
          <CardContent>
            <form onSubmit={handleSavePolicy} className="space-y-4 text-xs">
              <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/60 px-3 py-2.5">
                <span className="text-slate-200">Enable Rollback</span>
                <input
                  type="checkbox"
                  checked={policyDraft.enabled}
                  onChange={(e) =>
                    setPolicyDraft((p) => ({ ...p, enabled: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-slate-700 bg-surface-900 text-indigo-600"
                />
              </label>

              <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/60 px-3 py-2.5">
                <span className="text-slate-200">Require Verified-Healthy Build</span>
                <input
                  type="checkbox"
                  checked={policyDraft.require_verified_healthy}
                  onChange={(e) =>
                    setPolicyDraft((p) => ({ ...p, require_verified_healthy: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-slate-700 bg-surface-900 text-indigo-600"
                />
              </label>

              <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/60 px-3 py-2.5">
                <span className="text-slate-200">Allow Auto-Rollback</span>
                <input
                  type="checkbox"
                  checked={policyDraft.auto_rollback_enabled}
                  onChange={(e) =>
                    setPolicyDraft((p) => ({ ...p, auto_rollback_enabled: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-slate-700 bg-surface-900 text-indigo-600"
                />
              </label>

              <div>
                <label
                  htmlFor="max-rollback-depth"
                  className="mb-1.5 block font-medium text-slate-300"
                >
                  Max Rollback Depth (versions)
                </label>
                <input
                  id="max-rollback-depth"
                  type="number"
                  min={1}
                  max={20}
                  value={policyDraft.max_rollback_depth}
                  onChange={(e) =>
                    setPolicyDraft((p) => ({ ...p, max_rollback_depth: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3 py-2 font-mono text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={savingPolicy || !selectedAppId}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingPolicy ? 'Saving...' : 'Save Rollback Policy'}</span>
              </button>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Rollback Preview Panel */}
      {previewData && (
        <Card className="border-indigo-500/40">
          <CardHeader
            title="Rollback Execution Preview"
            description="Review target version verification status before switching the active container."
            action={
              <StatusBadge
                variant={previewData.eligible ? 'healthy' : 'offline'}
                label={previewData.eligible ? 'ELIGIBLE' : 'BLOCKED'}
              />
            }
          />
          <CardContent className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3.5">
                <p className="text-slate-400">Current Active Version</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-100">
                  {previewData.current_version
                    ? `v${previewData.current_version.version_number} (${previewData.current_version.image_tag})`
                    : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3.5">
                <p className="text-slate-400">Target Rollback Version</p>
                <p className="mt-1 font-mono text-sm font-semibold text-indigo-300">
                  {previewData.target_version
                    ? `v${previewData.target_version.version_number} (${previewData.target_version.image_tag})`
                    : 'None Available'}
                </p>
              </div>
            </div>

            {previewData.blockers?.length > 0 && (
              <div className="space-y-1 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-rose-200">
                {previewData.blockers.map((blocker) => (
                  <p key={blocker} className="flex items-center gap-1.5">
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{blocker}</span>
                  </p>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={rollbackReason}
                onChange={(e) => setRollbackReason(e.target.value)}
                placeholder="Reason for rollback (optional audit note)..."
                className="min-w-[240px] flex-1 rounded-lg border border-slate-700/80 bg-surface-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="rounded-lg border border-slate-700 bg-surface-950 px-3.5 py-2 text-xs text-slate-300 hover:text-white"
              >
                Dismiss
              </button>
              <button
                type="button"
                disabled={!previewData.eligible || executing}
                onClick={() => setConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Execute Safe Rollback</span>
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Rollback History Audit Table */}
      <Card>
        <CardHeader
          title="Rollback Audit History"
          description="Chronological record of executed rollbacks and post-rollback health verification."
          action={<History className="h-4 w-4 text-indigo-400" />}
        />
        <CardContent className="p-0">
          {events.length === 0 ? (
            <p className="px-5 py-6 text-xs text-slate-400">
              No rollback operations executed yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800/80 bg-surface-950/60 uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Application</th>
                    <th className="px-4 py-2.5 font-medium">Transition</th>
                    <th className="px-4 py-2.5 font-medium">Image Tag</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Verification</th>
                    <th className="px-4 py-2.5 font-medium">Reason</th>
                    <th className="px-4 py-2.5 font-medium">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {events.map((ev) => (
                    <tr key={ev.rollback_id} className="hover:bg-surface-850/50">
                      <td className="px-4 py-3 font-medium text-slate-100">
                        {ev.application_name}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-200">
                        v{ev.from_version_number ?? '?'} → v{ev.to_version_number}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">{ev.target_image_tag}</td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          variant={ev.status === 'ROLLED_BACK' ? 'healthy' : 'offline'}
                          label={ev.status}
                        />
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        {ev.verification_result}
                      </td>
                      <td className="px-4 py-3 text-slate-400">{ev.reason}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                        {formatTimestamp(ev.completed_at || ev.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmModal
        open={confirmOpen}
        tone="accent"
        title="Confirm Safe Rollback"
        description={
          previewData?.target_version
            ? `Roll back deployment ${previewData.deployment_id.slice(0, 8)} to v${previewData.target_version.version_number} (${previewData.target_version.image_tag}) and run post-rollback health verification?`
            : 'Execute rollback?'
        }
        confirmLabel="Execute Rollback"
        busy={executing}
        onConfirm={handleExecuteConfirmed}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
