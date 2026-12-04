import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileCode2,
  Hammer,
  History,
  Loader2,
  Package,
  RefreshCw,
  SearchCode,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from './Card';
import StatusBadge from './StatusBadge';

const BUILD_BADGE_MAP = {
  SUCCESS: { variant: 'healthy', label: 'SUCCESS' },
  FAILED: { variant: 'offline', label: 'FAILED' },
  BUILDING: { variant: 'checking', label: 'BUILDING' },
  INSPECTING: { variant: 'checking', label: 'INSPECTING' },
  PENDING: { variant: 'neutral', label: 'PENDING' },
};

function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : date.toLocaleString();
}

export default function ApplicationBuildPanel({
  application,
  inspection,
  inspecting,
  inspectError,
  building,
  buildError,
  latestBuild,
  builds,
  loadingBuilds,
  buildsError,
  onInspect,
  onBuild,
  onRefreshBuilds,
  onSelectBuild,
  onSimulateFailure,
  onOpenAutoFix,
}) {
  const [activeArtifactTab, setActiveArtifactTab] = useState('logs');

  if (!application) return null;

  const activeBuild = latestBuild || builds[0] || null;
  const activeBadge = activeBuild
    ? BUILD_BADGE_MAP[activeBuild.build_status] || BUILD_BADGE_MAP.PENDING
    : null;
  const dockerfileContent =
    activeBuild?.generated_dockerfile || inspection?.generated_dockerfile || null;
  const buildLogsContent = activeBuild?.build_logs || null;

  return (
    <Card>
      <CardHeader
        title={`Build & Inspection — ${application.application_name}`}
        description={`${application.repository_owner}/${application.repository_name} (${application.branch_name})`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onInspect(application.id)}
              disabled={inspecting || building}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-850 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {inspecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              ) : (
                <SearchCode className="h-3.5 w-3.5 text-indigo-400" />
              )}
              <span>{inspecting ? 'Inspecting...' : 'Inspect Project'}</span>
            </button>

            <button
              type="button"
              onClick={() => onBuild(application.id)}
              disabled={inspecting || building}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {building ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Hammer className="h-3.5 w-3.5" />
              )}
              <span>{building ? 'Building...' : 'Build Application'}</span>
            </button>

            {onSimulateFailure && (
              <button
                type="button"
                onClick={() => onSimulateFailure(application.id)}
                disabled={inspecting || building}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Simulate EACCES Fail</span>
              </button>
            )}
          </div>
        }
      />

      <CardContent className="space-y-6">
        {/* Framework, Package Manager & Build Status Overview */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <Cpu className="h-3.5 w-3.5 text-indigo-400" />
              <span>Detected Framework</span>
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-slate-100">
              {inspection?.detected_framework || activeBuild?.detected_framework || 'Not inspected yet'}
            </p>
            {inspection?.metadata?.detected_stack?.length > 0 && (
              <p className="mt-1 text-xs text-slate-400">
                Stack: {inspection.metadata.detected_stack.join(', ')}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <Package className="h-3.5 w-3.5 text-indigo-400" />
              <span>Package Manager</span>
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-slate-100">
              {inspection?.package_manager || activeBuild?.package_manager || '—'}
            </p>
            {inspection?.install_command && (
              <p className="mt-1 truncate font-mono text-[11px] text-slate-400" title={inspection.install_command}>
                {inspection.install_command}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-surface-950/80 p-4">
            <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wider text-slate-400">
              <span>Latest Build Status</span>
              {activeBadge && (
                <StatusBadge variant={activeBadge.variant} label={activeBadge.label} />
              )}
            </div>
            <p className="mt-2 font-mono text-sm font-semibold text-slate-100">
              {activeBuild ? activeBuild.build_status : 'NO BUILDS'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {activeBuild
                ? `Updated: ${formatTimestamp(activeBuild.build_completed_at || activeBuild.build_started_at || activeBuild.created_at)}`
                : 'Run Inspect Project or Build Application'}
            </p>
          </div>
        </div>

        {/* Inspection Details / Errors */}
        {inspectError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
            <strong className="font-semibold">Inspection Error:</strong> {inspectError}
          </div>
        )}

        {inspection && (
          <div
            className={`space-y-3 rounded-lg border p-4 text-xs ${
              inspection.supported
                ? 'border-slate-800 bg-surface-950/70'
                : 'border-rose-500/30 bg-rose-500/10'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileCode2 className="h-4 w-4 text-indigo-400" />
                <span className="font-semibold text-slate-100">Static Inspection Result</span>
              </div>
              <StatusBadge
                variant={inspection.supported ? 'healthy' : 'offline'}
                label={inspection.supported ? 'Supported' : 'Unsupported'}
              />
            </div>

            {inspection.detected_files.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">Manifests:</span>
                {inspection.detected_files.map((file) => (
                  <span
                    key={file}
                    className="rounded border border-slate-700 bg-surface-900 px-2 py-0.5 font-mono text-[11px] text-slate-200"
                  >
                    {file}
                  </span>
                ))}
              </div>
            )}

            {inspection.build_command && (
              <p className="text-slate-300">
                Build Command:{' '}
                <code className="rounded bg-surface-900 px-1.5 py-0.5 font-mono text-indigo-300">
                  {inspection.build_command}
                </code>
              </p>
            )}

            {inspection.warnings.length > 0 && (
              <div className="space-y-1 text-amber-300">
                {inspection.warnings.map((warn) => (
                  <p key={warn} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{warn}</span>
                  </p>
                ))}
              </div>
            )}

            {inspection.errors.length > 0 && (
              <div className="space-y-1 text-rose-200">
                {inspection.errors.map((err) => (
                  <p key={err} className="flex items-start gap-1.5">
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{err}</span>
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Build Result & Error Summary */}
        {buildError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
            <strong className="font-semibold">Build Request Error:</strong> {buildError}
          </div>
        )}

        {activeBuild && activeBuild.build_status === 'SUCCESS' && (
          <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Build Completed Successfully</p>
              <p className="mt-0.5 text-emerald-300/90">
                Build <span className="font-mono">{activeBuild.build_id}</span> finished cleanly inside an isolated non-root container.
              </p>
              {activeBuild.image_tag && (
                <p className="mt-1 truncate font-mono text-[11px] text-emerald-200/80">
                  Image: {activeBuild.image_tag} ({activeBuild.image_digest?.slice(0, 22)}...)
                </p>
              )}
            </div>
          </div>
        )}

        {activeBuild && activeBuild.build_status === 'FAILED' && (
          <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">Build Failed ({activeBuild.build_id})</p>
                {onOpenAutoFix && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenAutoFix({
                        application_id: application.id,
                        build_id: activeBuild.build_id,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    <span>Diagnose & Fix with AI Auto-Fix</span>
                  </button>
                )}
              </div>
              <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap rounded border border-rose-500/20 bg-surface-950/80 p-2.5 font-mono text-[11px] text-rose-200">
                {activeBuild.build_error_summary || 'Build failed without error output.'}
              </pre>
            </div>
          </div>
        )}

        {/* Build Logs & Hardened Dockerfile Viewer */}
        {(buildLogsContent || dockerfileContent) && (
          <div className="space-y-2 rounded-lg border border-slate-800 bg-surface-950/80 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Terminal className="h-3.5 w-3.5 text-indigo-400" />
                <span>Build Output & Container Spec</span>
              </div>
              <div className="flex items-center gap-1.5">
                {buildLogsContent && (
                  <button
                    type="button"
                    onClick={() => setActiveArtifactTab('logs')}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      activeArtifactTab === 'logs'
                        ? 'bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Build Logs
                  </button>
                )}
                {dockerfileContent && (
                  <button
                    type="button"
                    onClick={() => setActiveArtifactTab('dockerfile')}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      activeArtifactTab === 'dockerfile' || !buildLogsContent
                        ? 'bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Generated Dockerfile
                  </button>
                )}
              </div>
            </div>
            <pre className="max-h-56 overflow-auto rounded-md border border-slate-800/80 bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {activeArtifactTab === 'dockerfile' || !buildLogsContent
                ? dockerfileContent
                : buildLogsContent}
            </pre>
          </div>
        )}

        {/* Build History */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
              <History className="h-3.5 w-3.5 text-indigo-400" />
              <span>Build History</span>
            </div>
            <button
              type="button"
              onClick={() => onRefreshBuilds(application.id)}
              disabled={loadingBuilds}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loadingBuilds ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {loadingBuilds ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              <span>Loading build history...</span>
            </div>
          ) : buildsError ? (
            <p className="text-xs text-rose-300">{buildsError}</p>
          ) : builds.length === 0 ? (
            <p className="rounded-lg border border-slate-800/80 bg-surface-950/50 px-4 py-3 text-xs text-slate-400">
              No builds recorded for this application yet.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-800/80">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800/80 bg-surface-950/70 uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Build ID</th>
                    <th className="px-4 py-2.5 font-medium">Framework</th>
                    <th className="px-4 py-2.5 font-medium">Manager</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Started</th>
                    <th className="px-4 py-2.5 font-medium">Completed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {builds.map((item) => {
                    const badge = BUILD_BADGE_MAP[item.build_status] || BUILD_BADGE_MAP.PENDING;
                    const isSelected = activeBuild?.build_id === item.build_id;
                    return (
                      <tr
                        key={item.build_id}
                        onClick={() => onSelectBuild(item.build_id)}
                        className={`cursor-pointer transition-colors hover:bg-surface-850/60 ${
                          isSelected ? 'bg-indigo-500/5' : ''
                        }`}
                      >
                        <td className="px-4 py-2.5 font-mono text-slate-200">
                          {item.build_id.slice(0, 8)}...
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">
                          {item.detected_framework || '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-300">
                          {item.package_manager || '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge variant={badge.variant} label={badge.label} />
                        </td>
                        <td className="px-4 py-2.5 text-slate-400">
                          {formatTimestamp(item.build_started_at)}
                        </td>
                        <td className="px-4 py-2.5 text-slate-400">
                          {formatTimestamp(item.build_completed_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
