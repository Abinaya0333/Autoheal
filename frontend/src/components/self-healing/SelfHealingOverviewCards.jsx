import { Activity, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import StatCard from '../StatCard';
import StatusBadge from '../StatusBadge';

export default function SelfHealingOverviewCards({ summary }) {
  const total = summary?.total_attempts ?? 0;
  const recovered = summary?.recovered ?? 0;
  const failed = summary?.failed ?? 0;
  const recovering = summary?.recovering_deployments ?? 0;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard
        icon={Activity}
        label="Recovery Attempts"
        value={String(total)}
        caption="Total auto & manual attempts"
        badge={<StatusBadge variant="accent" label="Audit" showDot={false} />}
      />

      <StatCard
        icon={CheckCircle2}
        label="Successful Recoveries"
        value={String(recovered)}
        caption="Verified HEALTHY after action"
        badge={<StatusBadge variant="healthy" label="RECOVERED" />}
      />

      <StatCard
        icon={XCircle}
        label="Failed Recoveries"
        value={String(failed)}
        caption="Verification failed or execution error"
        badge={<StatusBadge variant="offline" label="FAILED" />}
      />

      <StatCard
        icon={RefreshCw}
        label="Currently Recovering"
        value={String(recovering)}
        caption="Deployments in PENDING/RUNNING"
        badge={
          <StatusBadge
            variant={recovering > 0 ? 'checking' : 'neutral'}
            label={recovering > 0 ? 'ACTIVE' : 'IDLE'}
            showDot={recovering > 0}
          />
        }
      />
    </div>
  );
}
