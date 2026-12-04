import { useEffect, useState } from 'react';
import {
  Boxes,
  Container,
  Database,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import { listApplications } from '../services/api';

const PLATFORM_MODULES = [
  {
    name: 'Frontend Control Plane',
    stack: 'React + Vite + Tailwind CSS',
    status: 'Ready',
    variant: 'healthy',
    notes: 'GitHub repository submission, validation, cloning, and application details UI active.',
  },
  {
    name: 'Backend API Service',
    stack: 'Python + FastAPI',
    status: 'Stage 1 Active',
    variant: 'accent',
    notes: 'Exposes /api/health and /api/applications/* validation, cloning, and registration routes.',
  },
  {
    name: 'Database Layer',
    stack: 'PostgreSQL + SQLAlchemy',
    status: 'Configured',
    variant: 'neutral',
    notes: 'Applications schema and environment-driven PostgreSQL connection configured.',
  },
  {
    name: 'Automated Build Engine',
    stack: 'Docker SDK + Node.js / Python Inspectors',
    status: 'Stage 2 Active',
    variant: 'accent',
    notes: 'Static project inspection, isolated build containers, and PostgreSQL build history active.',
  },
  {
    name: 'Runtime Deployment & AI Recovery',
    stack: 'Nginx + WebSockets + GPT-4o-mini',
    status: 'Deferred',
    variant: 'neutral',
    notes: 'Live routing, container deployment, telemetry, and auto-rollback begin in Stage 3+.',
  },
];

export default function DashboardPage({ healthState }) {
  const [appSummary, setAppSummary] = useState({
    loading: true,
    count: null,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    listApplications(controller.signal)
      .then((data) => {
        setAppSummary({
          loading: false,
          count: typeof data?.total === 'number' ? data.total : (data?.items?.length ?? 0),
          error: null,
        });
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        setAppSummary({
          loading: false,
          count: null,
          error: err.message || 'Database unavailable',
        });
      });
    return () => controller.abort();
  }, []);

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
          icon={Boxes}
          label="Registered Apps"
          value={appSummary.loading ? '...' : appSummary.count !== null ? String(appSummary.count) : '—'}
          caption={appSummary.error ? appSummary.error : 'Cloned GitHub repositories ready'}
          badge={
            <StatusBadge
              variant={appSummary.error ? 'offline' : 'accent'}
              label={appSummary.error ? 'DB Error' : 'Stage 1'}
              showDot={false}
            />
          }
        />

        <StatCard
          icon={Container}
          label="Active Containers"
          value="0"
          caption="Runtime deployment begins in Stage 3+"
          badge={<StatusBadge variant="neutral" label="Not Deployed" showDot={false} />}
        />

        <StatCard
          icon={ShieldCheck}
          label="Security Baseline"
          value="Enforced"
          caption="HTTPS GitHub only, isolated workspaces, no code exec"
          badge={<StatusBadge variant="healthy" label="Verified" />}
        />
      </div>

      {/* Platform Status Table + Live Health Payload */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Platform Modules"
            description="Current status of AutoHealCloud layers through Stage 1."
            action={<StatusBadge variant="accent" label="Stage 1" showDot={false} />}
          />
          <CardContent className="divide-y divide-slate-800/80 p-0">
            {PLATFORM_MODULES.map((mod) => (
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
                <span>Database layer</span>
                <span className="inline-flex items-center gap-1 font-mono text-slate-300">
                  <Database className="h-3.5 w-3.5 text-slate-400" />
                  PostgreSQL
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
