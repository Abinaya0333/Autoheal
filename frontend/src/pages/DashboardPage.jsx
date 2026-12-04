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
import { listApplicationDeployments, listApplications } from '../services/api';

const PLATFORM_MODULES = [
  {
    name: 'Frontend Control Plane',
    stack: 'React + Vite + Tailwind CSS',
    status: 'Ready',
    variant: 'healthy',
    notes: 'GitHub submission, inspection, Docker build, and runtime deployment management active.',
  },
  {
    name: 'Backend API & Proxy Gateway',
    stack: 'Python + FastAPI + Docker SDK',
    status: 'Stage 3 Active',
    variant: 'accent',
    notes: 'Manages repositories, builds, persistent images, container lifecycle, and /apps/{id} routing.',
  },
  {
    name: 'Database Layer',
    stack: 'PostgreSQL + SQLAlchemy',
    status: 'Configured',
    variant: 'neutral',
    notes: 'Persists applications, builds, and runtime deployments via environment configuration.',
  },
  {
    name: 'Monitoring & Health Intelligence',
    stack: 'Docker Stats + WebSockets + Alert Engine',
    status: 'Stage 4 Active',
    variant: 'accent',
    notes: 'Real-time CPU/memory/network telemetry, HTTP health classification, and deduplicated alerts active.',
  },
  {
    name: 'Automated Self-Healing Engine',
    stack: 'Policy Engine + Controlled Container Recovery',
    status: 'Stage 5 Active',
    variant: 'accent',
    notes: 'Confirmed failure detection, retry/cooldown policies, container restarts, and health verification active.',
  },
];

export default function DashboardPage({ healthState }) {
  const [summary, setSummary] = useState({
    loading: true,
    appCount: null,
    runningContainers: null,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    listApplications(controller.signal)
      .then(async (data) => {
        const apps = Array.isArray(data?.items) ? data.items : [];
        const depLists = await Promise.all(
          apps.map((app) => listApplicationDeployments(app.id, controller.signal))
        );
        const runningCount = depLists
          .flatMap((d) => (Array.isArray(d?.items) ? d.items : []))
          .filter((d) => d.deployment_status === 'RUNNING').length;

        setSummary({
          loading: false,
          appCount: typeof data?.total === 'number' ? data.total : apps.length,
          runningContainers: runningCount,
          error: null,
        });
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        setSummary({
          loading: false,
          appCount: null,
          runningContainers: null,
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
          value={summary.loading ? '...' : summary.appCount !== null ? String(summary.appCount) : '—'}
          caption={summary.error ? summary.error : 'Cloned GitHub repositories ready'}
          badge={
            <StatusBadge
              variant={summary.error ? 'offline' : 'accent'}
              label={summary.error ? 'DB Error' : 'Stage 1'}
              showDot={false}
            />
          }
        />

        <StatCard
          icon={Container}
          label="Active Containers"
          value={
            summary.loading
              ? '...'
              : summary.runningContainers !== null
                ? String(summary.runningContainers)
                : '—'
          }
          caption={
            summary.error
              ? 'Unable to query active deployments'
              : 'Isolated RUNNING application containers'
          }
          badge={
            <StatusBadge
              variant={
                summary.runningContainers > 0 ? 'healthy' : summary.error ? 'offline' : 'neutral'
              }
              label={summary.runningContainers > 0 ? 'Running' : 'Stage 3'}
              showDot={summary.runningContainers > 0}
            />
          }
        />

        <StatCard
          icon={ShieldCheck}
          label="Security Baseline"
          value="Enforced"
          caption="Non-root containers, no Docker socket, localhost-bound ports"
          badge={<StatusBadge variant="healthy" label="Verified" />}
        />
      </div>

      {/* Platform Status Table + Live Health Payload */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Platform Modules"
            description="Current status of AutoHealCloud layers through Stage 5."
            action={<StatusBadge variant="accent" label="Stage 5" showDot={false} />}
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
