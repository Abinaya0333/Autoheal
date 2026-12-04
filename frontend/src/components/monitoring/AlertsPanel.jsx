import { useState } from 'react';
import { Bell, Check, CheckCircle2, History } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../Card';
import StatusBadge from '../StatusBadge';

function formatTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export default function AlertsPanel({ alerts, acknowledgingId, onAcknowledge }) {
  const [tab, setTab] = useState('active');

  const activeAlerts = alerts.filter((a) => !a.resolved);
  const resolvedAlerts = alerts.filter((a) => a.resolved);
  const visible = tab === 'active' ? activeAlerts : resolvedAlerts;

  return (
    <Card>
      <CardHeader
        title="Alerts & Incident Log"
        description="Deduplicated operational alerts for resource pressure, container stops, restarts, and HTTP failures."
        action={
          <div className="inline-flex rounded-lg border border-slate-800 bg-surface-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setTab('active')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'active'
                  ? 'bg-indigo-500/20 text-indigo-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Bell className="h-3.5 w-3.5" />
              <span>Active ({activeAlerts.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('resolved')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'resolved'
                  ? 'bg-indigo-500/20 text-indigo-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>Resolved ({resolvedAlerts.length})</span>
            </button>
          </div>
        }
      />

      <CardContent className="p-0">
        {visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center text-xs text-slate-400">
            <CheckCircle2 className="h-6 w-6 text-emerald-400/80" />
            <p className="mt-2 font-medium text-slate-300">
              {tab === 'active' ? 'No Active Alerts' : 'No Resolved Alerts Yet'}
            </p>
            <p className="mt-0.5 text-slate-500">
              {tab === 'active'
                ? 'All monitored containers are within configured thresholds.'
                : 'Resolved incidents will appear here automatically once conditions recover.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {visible.map((alert) => (
              <div
                key={alert.alert_id}
                className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      variant={alert.severity === 'CRITICAL' ? 'offline' : 'checking'}
                      label={alert.severity}
                    />
                    <span className="font-mono text-xs font-semibold text-slate-100">
                      {alert.alert_type}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      Deployment {alert.deployment_id.slice(0, 8)}
                    </span>
                    {alert.acknowledged && (
                      <StatusBadge variant="accent" label="Acknowledged" showDot={false} />
                    )}
                    {alert.resolved && (
                      <StatusBadge variant="healthy" label="Resolved" showDot={false} />
                    )}
                  </div>
                  <p className="text-xs text-slate-300">{alert.description}</p>
                  <p className="font-mono text-[11px] text-slate-500">
                    Triggered: {formatTimestamp(alert.created_at)}
                    {alert.resolved_at ? ` • Resolved: ${formatTimestamp(alert.resolved_at)}` : ''}
                  </p>
                </div>

                {!alert.resolved && !alert.acknowledged && (
                  <button
                    type="button"
                    onClick={() => onAcknowledge(alert.alert_id)}
                    disabled={acknowledgingId === alert.alert_id}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500/50 hover:text-indigo-300 disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>
                      {acknowledgingId === alert.alert_id ? 'Acknowledging...' : 'Acknowledge'}
                    </span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
