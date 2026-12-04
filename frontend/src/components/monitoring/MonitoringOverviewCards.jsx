import { AlertTriangle, CheckCircle2, CloudOff, Layers, ShieldAlert } from 'lucide-react';
import StatCard from '../StatCard';
import StatusBadge from '../StatusBadge';

export default function MonitoringOverviewCards({ overview }) {
  const total = overview?.total_deployed_applications ?? 0;
  const healthy = overview?.healthy_containers ?? 0;
  const warning = overview?.warning_containers ?? 0;
  const critical = overview?.critical_containers ?? 0;
  const unavailable = overview?.unavailable_containers ?? 0;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <StatCard
        icon={Layers}
        label="Deployed Apps"
        value={String(total)}
        caption="Tracked deployments"
        badge={<StatusBadge variant="accent" label="Total" showDot={false} />}
      />

      <StatCard
        icon={CheckCircle2}
        label="Healthy"
        value={String(healthy)}
        caption="Passing resource & HTTP checks"
        badge={<StatusBadge variant="healthy" label="HEALTHY" />}
      />

      <StatCard
        icon={AlertTriangle}
        label="Warning"
        value={String(warning)}
        caption="Elevated resource usage"
        badge={<StatusBadge variant="checking" label="WARNING" />}
      />

      <StatCard
        icon={ShieldAlert}
        label="Critical"
        value={String(critical)}
        caption="Confirmed failures or stops"
        badge={<StatusBadge variant="offline" label="CRITICAL" />}
      />

      <StatCard
        icon={CloudOff}
        label="Unavailable"
        value={String(unavailable)}
        caption="Stopped, missing, or unknown"
        badge={<StatusBadge variant="neutral" label="OFFLINE" showDot={false} />}
      />
    </div>
  );
}
