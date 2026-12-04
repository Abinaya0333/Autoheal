import { Card } from './Card';

export default function StatCard({ icon: Icon, label, value, caption, badge }) {
  return (
    <Card className="p-5 transition-colors hover:border-slate-700/80">
      <div className="flex items-start justify-between gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-surface-850 text-indigo-400">
          {Icon && <Icon className="h-5 w-5" />}
        </div>
        {badge}
      </div>
      <div className="mt-4">
        <p className="text-xs font-medium uppercase tracking-wider text-slate-400">{label}</p>
        <p className="mt-1 text-xl font-semibold text-slate-100">{value}</p>
        {caption && <p className="mt-1 text-xs text-slate-400">{caption}</p>}
      </div>
    </Card>
  );
}
