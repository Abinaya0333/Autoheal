import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import ManualRecoveryModal from '../components/self-healing/ManualRecoveryModal';
import RecoveryHistoryTable from '../components/self-healing/RecoveryHistoryTable';
import RecoveryPoliciesPanel from '../components/self-healing/RecoveryPoliciesPanel';
import SelfHealingOverviewCards from '../components/self-healing/SelfHealingOverviewCards';
import {
  getMonitoringAlerts,
  getMonitoringToken,
  listSelfHealingEvents,
  listSelfHealingPolicies,
  setMonitoringToken,
  triggerManualRecovery,
  updateSelfHealingPolicy,
} from '../services/api';

export default function SelfHealingPage() {
  const [tokenInput, setTokenInput] = useState(() => getMonitoringToken());
  const [authRequired, setAuthRequired] = useState(false);

  const [policies, setPolicies] = useState([]);
  const [events, setEvents] = useState([]);
  const [summary, setSummary] = useState(null);
  const [alerts, setAlerts] = useState([]);

  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);
  const [notification, setNotification] = useState(null);
  const [error, setError] = useState(null);

  // Manual recovery modal state
  const [modalPolicy, setModalPolicy] = useState(null);
  const [modalExecuting, setModalExecuting] = useState(false);
  const [modalResult, setModalResult] = useState(null);
  const [modalError, setModalError] = useState(null);

  const loadData = useCallback(async (signal) => {
    setError(null);
    try {
      const [polResp, evResp, alertResp] = await Promise.all([
        listSelfHealingPolicies(signal),
        listSelfHealingEvents({ limit: 100 }, signal),
        getMonitoringAlerts({ resolved: false, limit: 100 }, signal),
      ]);
      setAuthRequired(false);
      setPolicies(Array.isArray(polResp?.items) ? polResp.items : []);
      setEvents(Array.isArray(evResp?.items) ? evResp.items : []);
      setSummary(evResp?.summary || null);
      setAlerts(Array.isArray(alertResp?.items) ? alertResp.items : []);
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (err.status === 401) {
        setAuthRequired(true);
        setError('Authentication required. Enter your MONITORING_API_TOKEN.');
      } else {
        setError(err.message || 'Unable to load self-healing data.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  async function handleSaveToken(event) {
    event.preventDefault();
    setMonitoringToken(tokenInput);
    setLoading(true);
    await loadData();
  }

  async function handleSavePolicy(deploymentId, payload) {
    setSavingId(deploymentId);
    setNotification(null);
    try {
      await updateSelfHealingPolicy(deploymentId, payload);
      await loadData();
      setNotification({
        type: 'success',
        message: 'Recovery policy updated successfully.',
      });
    } catch (err) {
      setNotification({
        type: 'error',
        message: err.message || 'Failed to update policy.',
      });
    } finally {
      setSavingId(null);
    }
  }

  function handleOpenManualRecover(policy) {
    setModalPolicy(policy);
    setModalResult(null);
    setModalError(null);
  }

  async function handleConfirmManualRecover({ action, reason }) {
    if (!modalPolicy) return;
    setModalExecuting(true);
    setModalError(null);
    setModalResult(null);
    try {
      const event = await triggerManualRecovery(modalPolicy.deployment_id, {
        action,
        reason,
      });
      setModalResult(event);
      await loadData();
    } catch (err) {
      setModalError(err.message || 'Manual recovery request was blocked or failed.');
      await loadData();
    } finally {
      setModalExecuting(false);
    }
  }

  const modalDefaultReason = modalPolicy
    ? alerts.find((a) => a.deployment_id === modalPolicy.deployment_id)?.description ||
      'Operator-initiated manual recovery check.'
    : '';

  if (authRequired) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader
          title="Self-Healing Authentication Required"
          description="Provide your configured MONITORING_API_TOKEN to manage recovery policies and actions."
          action={<StatusBadge variant="accent" label="Protected" showDot={false} />}
        />
        <CardContent>
          <form onSubmit={handleSaveToken} className="space-y-4">
            <div>
              <label
                htmlFor="sh-token"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Monitoring API Token
              </label>
              <input
                id="sh-token"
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
        <span>Loading self-healing policies and audit history...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {notification && (
        <div
          role="alert"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            notification.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {notification.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-400" />
            )}
            <span>{notification.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="opacity-75 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Self-Healing Overview</h2>
          <p className="text-xs text-slate-400">
            Automated failure confirmation, controlled container recovery, and health verification.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadData()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-900 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      <SelfHealingOverviewCards summary={summary} />

      <RecoveryPoliciesPanel
        policies={policies}
        savingId={savingId}
        onSavePolicy={handleSavePolicy}
        onRequestManualRecover={handleOpenManualRecover}
      />

      <RecoveryHistoryTable events={events} />

      {modalPolicy && (
        <ManualRecoveryModal
          policy={modalPolicy}
          defaultReason={modalDefaultReason}
          executing={modalExecuting}
          resultEvent={modalResult}
          error={modalError}
          onConfirm={handleConfirmManualRecover}
          onClose={() => setModalPolicy(null)}
        />
      )}
    </div>
  );
}
