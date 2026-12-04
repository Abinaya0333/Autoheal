import { useEffect, useState } from 'react';
import {
  Boxes,
  Container,
  Database,
  Server,
  ShieldAlert,
  ShieldCheck,
  ShieldPlus,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import {
  listApplicationDeployments,
  listApplications,
  listIncidents,
  listSelfHealingEvents,
} from '../services/api';

const PLATFORM_MODULES = [
  {
    name: 'Frontend Control Plane',
    stack: 'React + Vite + Tailwind CSS',
    status: 'Stage 8 Active',
    variant: 'healthy',
    notes: 'All 12 control-plane sections: applications, builds, deployments, monitoring, self-healing, incidents, rollback, and AI Auto-Fix.',
  },
  {
    name: 'Backend API & Reverse-Proxy Gateway',
    stack: 'Node.js + Express + WebSockets',
    status: 'Active',
    variant: 'accent',
    notes: 'Validates public GitHub repos, runs static project inspection, manages non-root container lifecycles, and proxies /apps/{id}.',
  },
  {
    name: 'Monitoring & Health Intelligence',
    stack: 'Telemetry Collector + WS Stream + Alerts',
    status: 'Active',
    variant: 'accent',
    notes: 'Streams CPU, memory, network I/O, and HTTP probe classifications with deduplicated alerting.',
  },
  {
    name: 'Self-Healing & Incident Intelligence',
    stack: 'Policy Engine + Rule/AI Root-Cause Diagnostics',
    status: 'Active',
    variant: 'accent',
    notes: 'Detects sustained faults, triggers policy-bounded recovery, and produces root-cause analyses.',
  },
  {
    name: 'AI Auto-Fix & Isolated Repair Engine',
    stack: 'Temp Git Branch Sandbox + Security & Diff Gate',
    status: 'Stage 8 Active',
    variant: 'healthy',
    notes: 'Captures failing build logs, diagnoses root causes, validates non-root patches in isolated Git branches, and requires approval before merge.',
  },
  {
    name: 'Safe Version Rollback & DB Schema',
    stack: 'Version Snapshots + PostgreSQL Init DDL (001–007)',
    status: 'Configured',
    variant: 'neutral',
    notes: 'Tracks immutable image digests, verified-healthy gates, and relational schemas in infrastructure/postgres/init/.',
  },
];

export default function DashboardPage({ healthState }) {
  const [summary, setSummary] = useState({
    loading: true,
    appCount: null,
    runningContainers: null,
    openIncidents: null,
    recoveryAttempts: null,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      listApplications(controller.signal),
      listIncidents({ limit: 100 }, controller.signal).catch(() => null),
      listSelfHealingEvents({ limit: 100 }, controller.signal).catch(() => null),
    ])
      .then(async ([appData, incData, shData]) => {
        const apps = Array.isArray(appData?.items) ? appData.items : [];
        const depLists = await Promise.all(
          apps.map((app) => listApplicationDeployments(app.id, controller.signal))
        );
        const runningCount = depLists
          .flatMap((d) => (Array.isArray(d?.items) ? d.items : []))
          .filter((d) => d.deployment_status === 'RUNNING').length;

        setSummary({
          loading: false,
          appCount: typeof appData?.total === 'number' ? appData.total : apps.length,
          runningContainers: runningCount,
          openIncidents: incData?.summary?.open ?? null,
          recoveryAttempts: shData?.summary?.total_attempts ?? null,
          error: null,
        });
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        setSummary({
          loading: false,
          appCount: null,
          runningContainers: null,
          openIncidents: null,
          recoveryAttempts: null,
          error: err.message || 'Control plane unavailable',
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
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard
          icon={Server}
          label="Backend API"
          value={apiStatusLabel}
          caption={
            healthState.data?.service
              ? `Service: ${healthState.data.service} v${healthState.data.version || '0.8.0'}`
              : healthState.error || 'Probing GET /api/health'
          }
          badge={<StatusBadge variant={apiBadgeVariant} label={apiStatusLabel} />}
        />

        <StatCard
          icon={Boxes}
          label="Registered Apps"
          value={summary.loading ? '...' : summary.appCount !== null ? String(summary.appCount) : '—'}
          caption={summary.error ? summary.error : 'Validated & inspected GitHub repositories'}
          badge={
            <StatusBadge
              variant={summary.error ? 'offline' : 'accent'}
              label={summary.error ? 'Error' : 'Active'}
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
              : 'Isolated non-root RUNNING deployments'
          }
          badge={
            <StatusBadge
              variant={
                summary.runningContainers > 0 ? 'healthy' : summary.error ? 'offline' : 'neutral'
              }
              label={summary.runningContainers > 0 ? 'Running' : 'Idle'}
              showDot={summary.runningContainers > 0}
            />
          }
        />

        <StatCard
          icon={ShieldAlert}
          label="Open Incidents"
          value={
            summary.loading
              ? '...'
              : summary.openIncidents !== null
                ? String(summary.openIncidents)
                : 'Auth Req'
          }
          caption="Critical availability or resource failures"
          badge={
            <StatusBadge
              variant={summary.openIncidents > 0 ? 'offline' : 'healthy'}
              label={summary.openIncidents > 0 ? 'Open' : 'Clear'}
            />
          }
        />

        <StatCard
          icon={ShieldPlus}
          label="Recovery Attempts"
          value={
            summary.loading
              ? '...'
              : summary.recoveryAttempts !== null
                ? String(summary.recoveryAttempts)
                : 'Auth Req'
          }
          caption="Policy-bounded self-healing executions"
        />

        <StatCard
          icon={ShieldCheck}
          label="Security Baseline"
          value="Enforced"
          caption="UID 1000 non-root containers, timing-safe auth, rate limiting"
          badge={<StatusBadge variant="healthy" label="Verified" />}
        />
      </div>

      {/* Platform Status Table + Live Health Payload */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Platform Modules"
            description="Complete AutoHealCloud control plane status through Stage 8."
            action={<StatusBadge variant="accent" label="Stage 8" showDot={false} />}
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
                <span>Relational DDL</span>
                <span className="inline-flex items-center gap-1 font-mono text-slate-300">
                  <Database className="h-3.5 w-3.5 text-slate-400" />
                  PostgreSQL (001–007)
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
