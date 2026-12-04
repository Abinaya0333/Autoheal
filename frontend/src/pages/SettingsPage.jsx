import { useState } from 'react';
import { CheckCircle2, KeyRound, Lock, Server, ShieldCheck } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import {
  getConfiguredApiBaseUrl,
  getMonitoringToken,
  setMonitoringToken,
} from '../services/api';

const SECURITY_CONTROLS = [
  'Non-root container execution (UID/GID 1000) with /app and /app/node_modules pre-owned before USER switch',
  'Capabilities dropped (cap_drop=ALL), no-new-privileges enabled, and Docker socket withheld from user apps',
  'Timing-safe monitoring token verification (crypto.timingSafeEqual) and per-IP sliding-window rate limiting',
  'Strict GitHub HTTPS URL & branch validation rejecting SSRF hosts, traversal tokens, and shell metacharacters',
  'Localhost-bound ephemeral ports proxied safely via /apps/{deploymentId}',
];

export default function SettingsPage({ onToast }) {
  const [tokenDraft, setTokenDraft] = useState(() => getMonitoringToken());
  const [savedNotice, setSavedNotice] = useState(false);

  function handleSaveToken(event) {
    event.preventDefault();
    setMonitoringToken(tokenDraft);
    setSavedNotice(true);
    onToast?.({
      type: 'success',
      title: 'Session Token Updated',
      message: tokenDraft.trim()
        ? 'Monitoring API token stored for the current browser session.'
        : 'Session monitoring token cleared.',
    });
    window.setTimeout(() => setSavedNotice(false), 3000);
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader
          title="Control Plane Connectivity & Auth"
          description="Runtime client configuration and session token management for protected endpoints."
          action={<StatusBadge variant="accent" label="Stage 7" showDot={false} />}
        />
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-surface-950 px-4 py-3">
            <div className="flex items-center gap-3">
              <Server className="h-4 w-4 text-indigo-400" />
              <span className="text-xs font-medium text-slate-300">API Base URL</span>
            </div>
            <span className="font-mono text-xs text-slate-200">
              {getConfiguredApiBaseUrl()}
            </span>
          </div>

          <form onSubmit={handleSaveToken} className="space-y-3 rounded-lg border border-slate-800 bg-surface-950/70 p-4">
            <div className="flex items-center justify-between">
              <label htmlFor="settings-token" className="text-xs font-medium text-slate-200">
                Session Monitoring Token
              </label>
              {savedNotice && (
                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Saved
                </span>
              )}
            </div>
            <input
              id="settings-token"
              type="password"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              placeholder="Optional override for MONITORING_API_TOKEN"
              className="w-full rounded-lg border border-slate-700/80 bg-surface-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-slate-400">
                Stored only in <code className="font-mono text-slate-300">sessionStorage</code>; never logged or committed.
              </p>
              <button
                type="submit"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>Apply Token</span>
              </button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader
          title="Security & Container Isolation Baseline"
          description="Hardened safeguards enforced across repository cloning, builds, and runtime deployments."
          action={<StatusBadge variant="healthy" label="Enforced" />}
        />
        <CardContent className="space-y-4">
          <ul className="space-y-2.5">
            {SECURITY_CONTROLS.map((rule) => (
              <li key={rule} className="flex items-start gap-2.5 text-xs text-slate-300">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{rule}</span>
              </li>
            ))}
          </ul>

          <div className="flex items-start gap-2.5 rounded-lg border border-indigo-500/25 bg-indigo-500/5 p-3 text-xs text-slate-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
            <span>
              Node.js Dockerfiles prepare <code className="font-mono text-indigo-300">/app</code> and{' '}
              <code className="font-mono text-indigo-300">/app/node_modules</code> ownership before
              switching to <code className="font-mono text-indigo-300">USER 1000:1000</code>,
              preventing <code className="font-mono text-rose-300">EACCES</code> on{' '}
              <code className="font-mono text-slate-200">npm ci</code>.
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
