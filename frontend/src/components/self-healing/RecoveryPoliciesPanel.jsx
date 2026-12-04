import { useEffect, useState } from 'react';
import { Play, RotateCcw, Save, Settings2 } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../Card';
import StatusBadge from '../StatusBadge';

function PolicyRow({ policy, savingId, onSave, onRequestManualRecover }) {
  const [enabled, setEnabled] = useState(policy.enabled);
  const [autoRecovery, setAutoRecovery] = useState(policy.auto_recovery_enabled);
  const [maxRetries, setMaxRetries] = useState(policy.max_retries);
  const [cooldownSeconds, setCooldownSeconds] = useState(policy.cooldown_seconds);

  useEffect(() => {
    setEnabled(policy.enabled);
    setAutoRecovery(policy.auto_recovery_enabled);
    setMaxRetries(policy.max_retries);
    setCooldownSeconds(policy.cooldown_seconds);
  }, [policy]);

  const isSaving = savingId === policy.deployment_id;
  const dirty =
    enabled !== policy.enabled ||
    autoRecovery !== policy.auto_recovery_enabled ||
    Number(maxRetries) !== policy.max_retries ||
    Number(cooldownSeconds) !== policy.cooldown_seconds;

  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-slate-100">
              {policy.application_name}
            </span>
            <span className="font-mono text-xs text-slate-400">
              {policy.deployment_id.slice(0, 8)}...
            </span>
            <StatusBadge
              variant={enabled ? 'healthy' : 'neutral'}
              label={enabled ? 'Policy Enabled' : 'Disabled'}
            />
            <StatusBadge
              variant={autoRecovery ? 'accent' : 'checking'}
              label={autoRecovery ? 'Automatic' : 'Manual Only'}
              showDot={false}
            />
          </div>
          <p className="mt-1 font-mono text-[11px] text-slate-400">
            Retries used: {policy.retry_count}/{policy.max_retries} • Permitted:{' '}
            {policy.permitted_actions.join(', ')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {policy.retry_count > 0 && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => onSave(policy.deployment_id, { reset_retry_count: true })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-950 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Retries</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onRequestManualRecover(policy)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20"
          >
            <Play className="h-3.5 w-3.5" />
            <span>Manual Recover</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="flex items-center justify-between rounded-lg border border-slate-800 bg-surface-950/70 px-3 py-2 text-xs text-slate-300">
          <span>Policy Enabled</span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 rounded border-slate-700 bg-surface-900 text-indigo-500 focus:ring-indigo-500"
          />
        </label>

        <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/70 px-3 py-2 text-xs text-slate-300">
          <span>Mode</span>
          <select
            value={autoRecovery ? 'AUTO' : 'MANUAL'}
            onChange={(e) => setAutoRecovery(e.target.value === 'AUTO')}
            className="rounded border border-slate-700 bg-surface-900 px-2 py-1 text-xs text-slate-100"
          >
            <option value="AUTO">Automatic</option>
            <option value="MANUAL">Manual</option>
          </select>
        </label>

        <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/70 px-3 py-2 text-xs text-slate-300">
          <span>Max Retries</span>
          <input
            type="number"
            min={1}
            max={10}
            value={maxRetries}
            onChange={(e) => setMaxRetries(e.target.value)}
            className="w-16 rounded border border-slate-700 bg-surface-900 px-2 py-1 text-right font-mono text-xs text-slate-100"
          />
        </label>

        <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/70 px-3 py-2 text-xs text-slate-300">
          <span>Cooldown (s)</span>
          <input
            type="number"
            min={10}
            max={3600}
            value={cooldownSeconds}
            onChange={(e) => setCooldownSeconds(e.target.value)}
            className="w-20 rounded border border-slate-700 bg-surface-900 px-2 py-1 text-right font-mono text-xs text-slate-100"
          />
        </label>

        <button
          type="button"
          disabled={!dirty || isSaving}
          onClick={() =>
            onSave(policy.deployment_id, {
              enabled,
              auto_recovery_enabled: autoRecovery,
              max_retries: Number(maxRetries),
              cooldown_seconds: Number(cooldownSeconds),
            })
          }
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{isSaving ? 'Saving...' : 'Save Policy'}</span>
        </button>
      </div>
    </div>
  );
}

export default function RecoveryPoliciesPanel({
  policies,
  savingId,
  onSavePolicy,
  onRequestManualRecover,
}) {
  return (
    <Card>
      <CardHeader
        title="Recovery Policies"
        description="Configure automatic vs manual recovery mode, retry limits, and cooldown windows per deployment."
        action={<Settings2 className="h-4 w-4 text-indigo-400" />}
      />
      <CardContent className="divide-y divide-slate-800/80 p-0">
        {policies.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-slate-400">
            No deployments found yet. Deploy an application to configure recovery policies.
          </p>
        ) : (
          policies.map((policy) => (
            <PolicyRow
              key={policy.id}
              policy={policy}
              savingId={savingId}
              onSave={onSavePolicy}
              onRequestManualRecover={onRequestManualRecover}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}
