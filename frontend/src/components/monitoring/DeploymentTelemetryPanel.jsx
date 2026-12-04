import {
  Activity,
  Clock,
  HeartPulse,
  Network,
  RefreshCw,
  RotateCcw,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../Card';
import StatusBadge from '../StatusBadge';
import MetricSparklineChart from './MetricSparklineChart';

const HEALTH_BADGE_MAP = {
  HEALTHY: { variant: 'healthy', label: 'HEALTHY' },
  WARNING: { variant: 'checking', label: 'WARNING' },
  CRITICAL: { variant: 'offline', label: 'CRITICAL' },
  UNKNOWN: { variant: 'neutral', label: 'UNKNOWN' },
};

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatUptime(seconds) {
  if (!seconds || seconds <= 0) return '0s';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatTimeLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString();
}

export default function DeploymentTelemetryPanel({
  deployment,
  metrics,
  healthCheck,
  wsConnected,
  onProbeHealth,
  probing,
}) {
  if (!deployment) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-slate-400">
          Select a deployed application to view live CPU, memory, network, and health telemetry.
        </CardContent>
      </Card>
    );
  }

  const latest = metrics[metrics.length - 1] || null;
  const classification =
    healthCheck?.health_classification ||
    latest?.health_classification ||
    deployment.health_classification ||
    'UNKNOWN';
  const healthBadge = HEALTH_BADGE_MAP[classification] || HEALTH_BADGE_MAP.UNKNOWN;

  const cpuSamples = metrics.map((m) => ({
    value: m.cpu_percent,
    label: formatTimeLabel(m.recorded_at),
  }));
  const memSamples = metrics.map((m) => ({
    value: m.memory_percent,
    label: formatTimeLabel(m.recorded_at),
  }));

  const memSubtitle = latest
    ? `${formatBytes(latest.memory_usage_bytes)} / ${formatBytes(latest.memory_limit_bytes)}`
    : 'Container memory limit';

  return (
    <Card>
      <CardHeader
        title={`Live Telemetry — ${deployment.application_name}`}
        description={`Deployment ${deployment.deployment_id.slice(0, 8)} • ${deployment.container_name || 'No container'}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                wsConnected
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
            >
              {wsConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              <span>{wsConnected ? 'WebSocket Live' : 'REST Sync'}</span>
            </span>

            <StatusBadge variant={healthBadge.variant} label={healthBadge.label} />

            <button
              type="button"
              onClick={onProbeHealth}
              disabled={probing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-950 px-2.5 py-1 text-xs text-slate-200 hover:border-slate-600 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${probing ? 'animate-spin' : ''}`} />
              <span>Probe Now</span>
            </button>
          </div>
        }
      />

      <CardContent className="space-y-6">
        {/* Live CPU & Memory Charts */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <MetricSparklineChart
            title="CPU Utilization"
            unit="%"
            color="#6366f1"
            samples={cpuSamples}
            subtitle="Docker cpu_stats / system_cpu_usage"
          />
          <MetricSparklineChart
            title="Memory Utilization"
            unit="%"
            color="#10b981"
            samples={memSamples}
            subtitle={memSubtitle}
          />
        </div>

        {/* Network I/O, Uptime, Restarts, State & Health Check Details */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Network className="h-3.5 w-3.5 text-indigo-400" />
              <span>Network I/O</span>
            </div>
            <p className="mt-2 font-mono text-xs text-slate-200">
              RX: {formatBytes(latest?.network_rx_bytes)}
            </p>
            <p className="mt-1 font-mono text-xs text-slate-200">
              TX: {formatBytes(latest?.network_tx_bytes)}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Clock className="h-3.5 w-3.5 text-indigo-400" />
              <span>Container Uptime</span>
            </div>
            <p className="mt-2 font-mono text-base font-semibold text-slate-100">
              {formatUptime(latest?.uptime_seconds ?? deployment.uptime_seconds)}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Exit Code: {latest?.exit_code !== null && latest?.exit_code !== undefined ? latest.exit_code : '—'}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <RotateCcw className="h-3.5 w-3.5 text-indigo-400" />
              <span>Container State & Restarts</span>
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-slate-100">
              {latest?.container_status || deployment.container_status || 'unknown'}
            </p>
            <p className="mt-1 font-mono text-xs text-slate-400">
              Restarts: {latest?.restart_count ?? deployment.restart_count ?? 0}
            </p>
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <HeartPulse className="h-3.5 w-3.5 text-indigo-400" />
              <span>Application HTTP Health</span>
            </div>
            <p className="mt-2 font-mono text-xs font-semibold text-slate-100">
              {healthCheck?.health_check_result || latest?.health_check_result || 'PENDING'}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              {healthCheck?.http_status_code
                ? `HTTP ${healthCheck.http_status_code} (${healthCheck.http_response_ms ?? 0} ms)`
                : healthCheck?.details || 'Awaiting probe'}
            </p>
          </div>
        </div>

        {healthCheck?.details && (
          <div className="flex items-start gap-2.5 rounded-lg border border-slate-800 bg-surface-950/60 px-4 py-3 text-xs text-slate-300">
            <Activity className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
            <span>{healthCheck.details}</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
