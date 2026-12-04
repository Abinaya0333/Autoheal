import { Lock, Server } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { getConfiguredApiBaseUrl } from '../services/api';

const SECURITY_CONTROLS = [
  'Credentials managed exclusively via environment variables (.env excluded from Git)',
  'Docker socket (/var/run/docker.sock) is not exposed to application containers',
  'Arbitrary command execution and untrusted repository runs are disabled',
  'CORS restricted to configured local development origins',
];

export default function SettingsPage() {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader
          title="Frontend Environment"
          description="Runtime client configuration for local control-plane connectivity."
          action={<StatusBadge variant="accent" label="Read-Only" showDot={false} />}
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
          <p className="text-xs text-slate-400">
            Configure <code className="font-mono text-slate-300">VITE_API_BASE_URL</code> in your
            local <code className="font-mono text-slate-300">.env</code> file to override the default
            Vite dev proxy.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader
          title="Stage 0 Security Baseline"
          description="Active safeguards enforced in the foundation release."
          action={<StatusBadge variant="healthy" label="Enforced" />}
        />
        <CardContent>
          <ul className="space-y-2.5">
            {SECURITY_CONTROLS.map((rule) => (
              <li key={rule} className="flex items-start gap-2.5 text-xs text-slate-300">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{rule}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
