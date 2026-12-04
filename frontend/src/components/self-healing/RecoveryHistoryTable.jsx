import { History } from 'lucide-react';
import { Card, CardContent, CardHeader } from '../Card';
import StatusBadge from '../StatusBadge';

const STATUS_BADGE = {
  PENDING: { variant: 'neutral', label: 'PENDING' },
  RUNNING: { variant: 'checking', label: 'RUNNING' },
  RECOVERED: { variant: 'healthy', label: 'RECOVERED' },
  FAILED: { variant: 'offline', label: 'FAILED' },
  BLOCKED: { variant: 'offline', label: 'BLOCKED' },
};

function formatTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export default function RecoveryHistoryTable({ events }) {
  return (
    <Card>
      <CardHeader
        title="Recovery History"
        description="Complete audit trail of automatic and manual recovery attempts with verification outcomes."
        action={<History className="h-4 w-4 text-indigo-400" />}
      />
      <CardContent className="p-0">
        {events.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-slate-400">
            No recovery events recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 bg-surface-950/60 uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Deployment</th>
                  <th className="px-5 py-3 font-medium">Failure Reason</th>
                  <th className="px-5 py-3 font-medium">Action</th>
                  <th className="px-5 py-3 font-medium">Attempt</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium">Verification</th>
                  <th className="px-5 py-3 font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {events.map((ev) => {
                  const badge = STATUS_BADGE[ev.status] || STATUS_BADGE.PENDING;
                  return (
                    <tr key={ev.id} className="hover:bg-surface-850/50">
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-slate-100">
                          {ev.application_name || 'Deployment'}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {ev.deployment_id.slice(0, 8)}... ({ev.trigger_mode})
                        </p>
                      </td>
                      <td className="max-w-xs px-5 py-3.5 text-slate-300">
                        <p className="line-clamp-2">{ev.failure_reason}</p>
                        {ev.error_message && (
                          <p className="mt-1 line-clamp-1 font-mono text-[11px] text-rose-300">
                            {ev.error_message}
                          </p>
                        )}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-slate-200">
                        {ev.recovery_action}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-slate-300">
                        #{ev.attempt_number}
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge variant={badge.variant} label={badge.label} />
                      </td>
                      <td className="px-5 py-3.5 font-mono text-slate-300">
                        {ev.verification_result || '—'}
                      </td>
                      <td className="px-5 py-3.5 text-slate-400">
                        {formatTimestamp(ev.created_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
