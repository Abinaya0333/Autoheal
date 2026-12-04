import { ExternalLink, GitBranch, PackageCheck, X } from 'lucide-react';
import StatusBadge from './StatusBadge';

function formatTimestamp(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function ApplicationDetailsModal({ application, loading, error, onClose }) {
  if (!application && !loading && !error) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-details-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-800 bg-surface-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <PackageCheck className="h-5 w-5 text-indigo-400" />
            <h3 id="app-details-title" className="text-base font-semibold text-slate-100">
              Application Details
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label="Close application details"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {loading ? (
            <p className="py-6 text-center text-sm text-slate-400">
              Loading application details...
            </p>
          ) : error ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">
              {error}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-lg font-semibold text-slate-100">
                    {application.application_name}
                  </p>
                  <p className="font-mono text-xs text-slate-400">
                    {application.repository_owner}/{application.repository_name}
                  </p>
                </div>
                <StatusBadge variant="healthy" label={application.status} />
              </div>

              <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-surface-950/70">
                <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-slate-400">Application ID</span>
                  <span className="font-mono text-xs text-slate-200">{application.id}</span>
                </div>

                <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-slate-400">Repository URL</span>
                  <a
                    href={application.repository_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 font-mono text-xs text-indigo-300 hover:text-indigo-200"
                  >
                    <span className="truncate">{application.repository_url}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  </a>
                </div>

                <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-slate-400">Branch</span>
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-200">
                    <GitBranch className="h-3.5 w-3.5 text-slate-400" />
                    {application.branch_name}
                  </span>
                </div>

                <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-slate-400">Registered At</span>
                  <span className="font-mono text-xs text-slate-300">
                    {formatTimestamp(application.created_at)}
                  </span>
                </div>

                <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-slate-400">Last Updated</span>
                  <span className="font-mono text-xs text-slate-300">
                    {formatTimestamp(application.updated_at)}
                  </span>
                </div>
              </div>

              <p className="rounded-lg border border-slate-800 bg-surface-850/60 px-3.5 py-2.5 text-xs text-slate-400">
                Status <strong className="text-slate-200">{application.status}</strong> indicates the
                repository is cloned into an isolated workspace and registered for static
                inspection, non-root container builds, health monitoring, self-healing, and rollback.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
