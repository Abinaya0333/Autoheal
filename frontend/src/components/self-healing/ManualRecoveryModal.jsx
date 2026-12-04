import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, X, XCircle } from 'lucide-react';
import StatusBadge from '../StatusBadge';

const STATUS_BADGE = {
  PENDING: { variant: 'neutral', label: 'PENDING' },
  RUNNING: { variant: 'checking', label: 'RUNNING' },
  RECOVERED: { variant: 'healthy', label: 'RECOVERED' },
  FAILED: { variant: 'offline', label: 'FAILED' },
  BLOCKED: { variant: 'offline', label: 'BLOCKED' },
};

export default function ManualRecoveryModal({
  policy,
  defaultReason,
  executing,
  resultEvent,
  error,
  onConfirm,
  onClose,
}) {
  const [action, setAction] = useState(
    policy?.permitted_actions?.[0] || 'RESTART_CONTAINER'
  );
  const [reason, setReason] = useState(
    defaultReason || 'Operator-initiated manual recovery check.'
  );
  const [confirmed, setConfirmed] = useState(false);

  if (!policy) return null;

  const resultBadge = resultEvent
    ? STATUS_BADGE[resultEvent.status] || STATUS_BADGE.PENDING
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-recovery-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-800 bg-surface-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 text-indigo-400" />
            <h3 id="manual-recovery-title" className="text-base font-semibold text-slate-100">
              Confirm Manual Recovery
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <div className="rounded-lg border border-slate-800 bg-surface-950/75 p-3.5">
            <p className="font-semibold text-slate-100">{policy.application_name}</p>
            <p className="mt-0.5 font-mono text-slate-400">
              Deployment: {policy.deployment_id} • Retries: {policy.retry_count}/{policy.max_retries}
            </p>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-slate-300">
              Controlled Recovery Action
            </label>
            <select
              value={action}
              onChange={(e) => setAction(e.target.value)}
              disabled={executing}
              className="w-full rounded-lg border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-slate-100"
            >
              {policy.permitted_actions.map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-slate-300">
              Reason for Recovery
            </label>
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={executing}
              className="w-full rounded-lg border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <label className="flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-amber-200">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={executing}
              className="mt-0.5 h-4 w-4 rounded border-amber-500/50 bg-surface-950 text-indigo-500"
            />
            <span>
              I confirm executing <strong className="font-mono">{action}</strong> on this managed
              deployment container subject to policy cooldown and retry limits.
            </span>
          </label>

          {executing && (
            <div className="flex items-center gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 p-3 text-indigo-200">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span>Executing recovery and running health verification...</span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {resultEvent && (
            <div className="space-y-2 rounded-lg border border-slate-800 bg-surface-950 p-3.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Execution Result</span>
                <StatusBadge variant={resultBadge.variant} label={resultBadge.label} />
              </div>
              <p className="text-slate-300">
                Verification:{' '}
                <span className="font-mono text-slate-100">
                  {resultEvent.verification_result || '—'}
                </span>
              </p>
              {resultEvent.status === 'RECOVERED' ? (
                <p className="flex items-center gap-1.5 text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Deployment recovered and passed health verification.</span>
                </p>
              ) : (
                resultEvent.error_message && (
                  <p className="flex items-start gap-1.5 text-rose-300">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{resultEvent.error_message}</span>
                  </p>
                )
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-surface-950 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!confirmed || executing || !reason.trim()}
              onClick={() => onConfirm({ action, reason: reason.trim() })}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {executing ? 'Recovering...' : 'Execute Recovery'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
