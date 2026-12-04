import { Card, CardContent } from './Card';
import StatusBadge from './StatusBadge';

export default function EmptyState({ icon: Icon, title, description, stageLabel = 'Planned for Later Stage' }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center py-14 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-surface-850 text-indigo-400">
          {Icon && <Icon className="h-6 w-6" />}
        </div>
        <div className="mt-4">
          <StatusBadge variant="accent" label={stageLabel} showDot={false} />
        </div>
        <h3 className="mt-3 text-base font-semibold text-slate-100">{title}</h3>
        <p className="mt-1.5 max-w-md text-sm text-slate-400">{description}</p>
      </CardContent>
    </Card>
  );
}
