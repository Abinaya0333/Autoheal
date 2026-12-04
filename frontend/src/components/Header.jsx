import { Menu, RefreshCw } from 'lucide-react';
import StatusBadge from './StatusBadge';

export default function Header({ title, onOpenMenu, healthState, onRefreshHealth }) {
  const statusMap = {
    healthy: { variant: 'healthy', label: 'API Healthy' },
    offline: { variant: 'offline', label: 'API Unreachable' },
    checking: { variant: 'checking', label: 'Checking API...' },
  };

  const badge = statusMap[healthState.status] || statusMap.checking;

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-800/80 bg-surface-950/85 px-4 backdrop-blur-md sm:px-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onOpenMenu}
          className="rounded-lg border border-slate-800 bg-surface-900 p-2 text-slate-300 hover:bg-slate-800 hover:text-white lg:hidden"
          aria-label="Open navigation"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div>
          <h1 className="text-base font-semibold text-slate-100 sm:text-lg">{title}</h1>
        </div>
      </div>

      <div className="flex items-center gap-2.5">
        <StatusBadge variant={badge.variant} label={badge.label} />
        <button
          type="button"
          onClick={onRefreshHealth}
          disabled={healthState.status === 'checking'}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          title="Check backend /api/health endpoint"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              healthState.status === 'checking' ? 'animate-spin' : ''
            }`}
          />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>
    </header>
  );
}
