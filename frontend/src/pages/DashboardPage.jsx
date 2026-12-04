import {
  Container,
  Database,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';

const FOUNDATION_MODULES = [
  {
    name: 'Frontend Control Plane',
    stack: 'React + Vite + Tailwind CSS',
    status: 'Ready',
    variant: 'healthy',
    notes: 'Responsive dark UI shell and sidebar navigation initialized.',
  },
  {
    name: 'Backend API Service',
    stack: 'Python + FastAPI',
    status: 'Stage 0 Active',
    variant: 'accent',
    notes: 'Exposes GET /api/health with CORS and structured error handlers.',
  },
  {
    name: 'Database Layer',
    stack: 'PostgreSQL + SQLAlchemy Config',
    status: 'Configured',
    variant: 'neutral',
    notes: 'Environment-driven connection config and Docker Compose service defined.',
  },
  {
    name: 'Execution & Orchestration',
    stack: 'Docker SDK + Nginx + AI Recovery',
    status: 'Deferred',
    variant: 'neutral',
    notes: 'Repository cloning, builds, routing, and rollback begin in later stages.',
  },
];

export default function DashboardPage({ healthState }) {
  const apiStatusLabel =
    healthState.status === 'healthy'
      ? 'Healthy'
      : healthState.status === 'offline'
        ? 'Offline'
        : 'Checking';

  const apiBadgeVariant =
    healthState.status === 'healthy'
      ? 'healthy'
      : healthState.status === 'offline'
        ? 'offline'
        : 'checking';

  return (
    <div className="space-y-6">
      {/* Summary Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={Server}
          label="Backend API"
          value={apiStatusLabel}
          caption={
            healthState.data?.service
              ? `Service: ${healthState.data.service}`
              : healthState.error || 'Probing GET /api/health'
          }
          badge={<StatusBadge variant={apiBadgeVariant} label={apiStatusLabel} />}
        />

        <StatCard
          icon={Database}
          label="PostgreSQL"
          value="Configured"
          caption="Environment-driven connection settings"
          badge={<StatusBadge variant="neutral" label="Compose Ready" showDot={false} />}
        />

        <StatCard
          icon={Container}
          label="Active Containers"
          value="0"
          caption="Container execution begins in Stage 1+"
          badge={<StatusBadge variant="neutral" label="Stage 0" showDot={false} />}
        />

        <StatCard
          icon={ShieldCheck}
          label="Security Baseline"
          value="Enforced"
          caption="No Docker socket mount, no hardcoded secrets"
          badge={<StatusBadge variant="healthy" label="Verified" />}
        />
      </div>

      {/* Foundation Status Table + Live Health Payload */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Stage 0 Foundation Modules"
            description="Core architectural layers initialized for the AutoHealCloud platform."
            action={<StatusBadge variant="accent" label="Stage 0" showDot={false} />}
          />
          <CardContent className="divide-y divide-slate-800/80 p-0">
            {FOUNDATION_MODULES.map((mod) => (
              <div
                key={mod.name}
                className="flex flex-col justify-between gap-2 px-5 py-4 sm:flex-row sm:items-center"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-100">{mod.name}</span>
                    <span className="font-mono text-xs text-slate-400">{mod.stack}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{mod.notes}</p>
                </div>
                <div className="shrink-0">
                  <StatusBadge variant={mod.variant} label={mod.status} />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader
            title="Live Health Probe"
            description="Direct response from GET /api/health"
          />
          <CardContent className="space-y-4">
            <div className="rounded-lg border border-slate-800 bg-surface-950 p-3.5 font-mono text-xs text-slate-300">
              {healthState.status === 'healthy' && healthState.data ? (
                <pre className="overflow-x-auto whitespace-pre-wrap text-emerald-300">
                  {JSON.stringify(healthState.data, null, 2)}
                </pre>
              ) : healthState.status === 'offline' ? (
                <p className="text-rose-300">
                  {healthState.error || 'Backend server is not reachable.'}
                </p>
              ) : (
                <p className="text-amber-300">Checking /api/health...</p>
              )}
            </div>

            <div className="space-y-2 text-xs text-slate-400">
              <div className="flex items-center justify-between">
                <span>Last checked</span>
                <span className="font-mono text-slate-300">
                  {healthState.lastChecked || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Execution mode</span>
                <span className="font-mono text-slate-300">Stage 0 (Foundation)</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
