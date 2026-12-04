import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import EmptyState from '../components/EmptyState';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import {
  analyzeIncident,
  getIncidentAnalysis,
  getMonitoringToken,
  listIncidents,
  resolveIncident,
  setMonitoringToken,
} from '../services/api';

const STATUS_BADGE = {
  OPEN: { variant: 'offline', label: 'OPEN' },
  ANALYZING: { variant: 'checking', label: 'ANALYZING' },
  RESOLVED: { variant: 'healthy', label: 'RESOLVED' },
};

const SEVERITY_BADGE = {
  CRITICAL: { variant: 'offline', label: 'CRITICAL' },
  WARNING: { variant: 'checking', label: 'WARNING' },
  INFO: { variant: 'neutral', label: 'INFO' },
};

function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : date.toLocaleString();
}

export default function IncidentsPage({ onToast, onOpenAutoFix }) {
  const [tokenInput, setTokenInput] = useState(() => getMonitoringToken());
  const [authRequired, setAuthRequired] = useState(false);

  const [incidents, setIncidents] = useState([]);
  const [summary, setSummary] = useState({ total: 0, open: 0, analyzing: 0, resolved: 0 });
  const [selectedIncident, setSelectedIncident] = useState(null);
  const [analysis, setAnalysis] = useState(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [resolutionNotes, setResolutionNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);
  const [analyzingId, setAnalyzingId] = useState(null);
  const [resolvingId, setResolvingId] = useState(null);
  const [error, setError] = useState(null);

  const loadIncidents = useCallback(
    async (signal) => {
      setError(null);
      try {
        const res = await listIncidents(
          {
            status: statusFilter || undefined,
            severity: severityFilter || undefined,
            limit: 150,
          },
          signal
        );
        setAuthRequired(false);
        const items = Array.isArray(res?.items) ? res.items : [];
        setIncidents(items);
        setSummary(
          res?.summary || {
            total: items.length,
            open: items.filter((i) => i.status === 'OPEN').length,
            analyzing: items.filter((i) => i.status === 'ANALYZING').length,
            resolved: items.filter((i) => i.status === 'RESOLVED').length,
          }
        );
        setSelectedIncident((prev) => {
          if (prev && items.some((i) => i.incident_id === prev.incident_id)) {
            return items.find((i) => i.incident_id === prev.incident_id);
          }
          return items[0] || null;
        });
      } catch (err) {
        if (err.name === 'AbortError') return;
        if (err.status === 401) {
          setAuthRequired(true);
          setError('Authentication required. Enter your MONITORING_API_TOKEN.');
        } else {
          setError(err.message || 'Unable to load incidents.');
        }
      } finally {
        setLoading(false);
      }
    },
    [statusFilter, severityFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadIncidents(controller.signal);
    return () => controller.abort();
  }, [loadIncidents]);

  useEffect(() => {
    if (!selectedIncident?.incident_id || authRequired) {
      setAnalysis(null);
      return undefined;
    }
    if (!selectedIncident.has_analysis) {
      setAnalysis(null);
      return undefined;
    }
    const controller = new AbortController();
    setLoadingAnalysis(true);
    getIncidentAnalysis(selectedIncident.incident_id, controller.signal)
      .then((res) => setAnalysis(res))
      .catch((err) => {
        if (err.name !== 'AbortError') setAnalysis(null);
      })
      .finally(() => setLoadingAnalysis(false));
    return () => controller.abort();
  }, [selectedIncident?.incident_id, selectedIncident?.has_analysis, authRequired]);

  async function handleSaveToken(event) {
    event.preventDefault();
    setMonitoringToken(tokenInput);
    setLoading(true);
    await loadIncidents();
  }

  async function handleAnalyze(incidentId) {
    setAnalyzingId(incidentId);
    setError(null);
    try {
      const result = await analyzeIncident(incidentId);
      setAnalysis(result);
      await loadIncidents();
      onToast?.({
        type: 'success',
        title: 'Incident Analyzed',
        message: `Generated root-cause diagnostics via ${result.analysis_source}.`,
      });
    } catch (err) {
      setError(err.message || 'Incident analysis failed.');
      onToast?.({
        type: 'error',
        title: 'Analysis Failed',
        message: err.message || 'Incident analysis failed.',
      });
    } finally {
      setAnalyzingId(null);
    }
  }

  async function handleResolve(incidentId) {
    setResolvingId(incidentId);
    setError(null);
    try {
      await resolveIncident(
        incidentId,
        resolutionNotes.trim() || 'Resolved by platform operator after verification.'
      );
      setResolutionNotes('');
      await loadIncidents();
      onToast?.({
        type: 'success',
        title: 'Incident Resolved',
        message: `Incident ${incidentId.slice(0, 8)} marked as RESOLVED.`,
      });
    } catch (err) {
      setError(err.message || 'Failed to resolve incident.');
      onToast?.({
        type: 'error',
        title: 'Resolve Failed',
        message: err.message || 'Failed to resolve incident.',
      });
    } finally {
      setResolvingId(null);
    }
  }

  const filteredIncidents = incidents.filter((item) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      item.title?.toLowerCase().includes(q) ||
      item.category?.toLowerCase().includes(q) ||
      item.application_name?.toLowerCase().includes(q) ||
      item.summary?.toLowerCase().includes(q)
    );
  });

  if (authRequired) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader
          title="Incident Intelligence Authentication"
          description="Provide your configured MONITORING_API_TOKEN to inspect and analyze platform incidents."
          action={<StatusBadge variant="accent" label="Protected" showDot={false} />}
        />
        <CardContent>
          <form onSubmit={handleSaveToken} className="space-y-4">
            <div>
              <label
                htmlFor="inc-token"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Monitoring API Token
              </label>
              <input
                id="inc-token"
                type="password"
                required
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Enter MONITORING_API_TOKEN"
                className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            {error && <p className="text-xs text-rose-300">{error}</p>}
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              <KeyRound className="h-4 w-4" />
              <span>Authenticate</span>
            </button>
          </form>
        </CardContent>
      </Card>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
        <span>Loading incident telemetry and root-cause diagnostics...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Overview Stats */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={ShieldAlert}
          label="Total Incidents"
          value={String(summary.total ?? 0)}
          caption="Detected critical container & health events"
        />
        <StatCard
          icon={AlertTriangle}
          label="Open Incidents"
          value={String(summary.open ?? 0)}
          caption="Awaiting diagnostics or remediation"
          badge={
            <StatusBadge
              variant={summary.open > 0 ? 'offline' : 'healthy'}
              label={summary.open > 0 ? 'Attention' : 'Clear'}
            />
          }
        />
        <StatCard
          icon={Cpu}
          label="Analyzing"
          value={String(summary.analyzing ?? 0)}
          caption="Root-cause diagnosis generated"
        />
        <StatCard
          icon={CheckCircle2}
          label="Resolved"
          value={String(summary.resolved ?? 0)}
          caption="Verified closed by operator or self-healing"
        />
      </div>

      {/* Filters & Incident Table */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Incident History"
            description="Categorized failures from container exits, CPU/memory saturation, and HTTP probe faults."
            action={
              <button
                type="button"
                onClick={() => loadIncidents()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-950 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Refresh</span>
              </button>
            }
          />
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[180px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search incidents, apps, categories..."
                  className="w-full rounded-lg border border-slate-700/80 bg-surface-950 py-2 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <select
                aria-label="Filter incident status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-700/80 bg-surface-950 px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              >
                <option value="">All Statuses</option>
                <option value="OPEN">OPEN</option>
                <option value="ANALYZING">ANALYZING</option>
                <option value="RESOLVED">RESOLVED</option>
              </select>
              <select
                aria-label="Filter incident severity"
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                className="rounded-lg border border-slate-700/80 bg-surface-950 px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              >
                <option value="">All Severities</option>
                <option value="CRITICAL">CRITICAL</option>
                <option value="WARNING">WARNING</option>
                <option value="INFO">INFO</option>
              </select>
            </div>

            {filteredIncidents.length === 0 ? (
              <EmptyState
                icon={ShieldAlert}
                stageLabel="No Active Incidents"
                title="No Matching Incidents"
                description="All monitored deployments are currently operating cleanly. You can simulate a fault on the Deployments page to test incident detection and root-cause analysis."
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-800/80">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800/80 bg-surface-950/70 uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Incident</th>
                      <th className="px-4 py-2.5 font-medium">Category</th>
                      <th className="px-4 py-2.5 font-medium">Severity</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Detected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredIncidents.map((inc) => {
                      const stBadge = STATUS_BADGE[inc.status] || STATUS_BADGE.OPEN;
                      const sevBadge = SEVERITY_BADGE[inc.severity] || SEVERITY_BADGE.CRITICAL;
                      const isSelected = selectedIncident?.incident_id === inc.incident_id;
                      return (
                        <tr
                          key={inc.incident_id}
                          onClick={() => setSelectedIncident(inc)}
                          className={`cursor-pointer transition-colors hover:bg-surface-850/60 ${
                            isSelected ? 'bg-indigo-500/10' : ''
                          }`}
                        >
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-100">{inc.title}</p>
                            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                              {inc.application_name}
                            </p>
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-300">{inc.category}</td>
                          <td className="px-4 py-3">
                            <StatusBadge variant={sevBadge.variant} label={sevBadge.label} />
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge variant={stBadge.variant} label={stBadge.label} />
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                            {formatTimestamp(inc.detected_at)}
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

        {/* Root-Cause Diagnostics & Resolution Panel */}
        <Card>
          <CardHeader
            title="Incident Intelligence"
            description="Evidence-backed root cause & remediation guidance."
            action={
              selectedIncident && (
                <StatusBadge
                  variant={(STATUS_BADGE[selectedIncident.status] || STATUS_BADGE.OPEN).variant}
                  label={selectedIncident.status}
                />
              )
            }
          />
          <CardContent className="space-y-4 text-xs">
            {!selectedIncident ? (
              <p className="py-6 text-center text-slate-400">
                Select an incident from the table to inspect diagnostics and resolve it.
              </p>
            ) : (
              <>
                <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3.5">
                  <p className="font-semibold text-slate-100">{selectedIncident.title}</p>
                  <p className="mt-1 leading-relaxed text-slate-400">{selectedIncident.summary}</p>
                  <div className="mt-2.5 flex flex-wrap gap-2 font-mono text-[11px] text-slate-400">
                    <span>App: {selectedIncident.application_name}</span>
                    <span>•</span>
                    <span>Cat: {selectedIncident.category}</span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleAnalyze(selectedIncident.incident_id)}
                    disabled={analyzingId === selectedIncident.incident_id}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {analyzingId === selectedIncident.incident_id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {analyzingId === selectedIncident.incident_id
                        ? 'Analyzing...'
                        : analysis
                          ? 'Re-Run Analysis'
                          : 'Analyze Root Cause'}
                    </span>
                  </button>

                  {onOpenAutoFix && selectedIncident.status !== 'RESOLVED' && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenAutoFix({
                          application_id: selectedIncident.application_id,
                          deployment_id: selectedIncident.deployment_id,
                          incident_id: selectedIncident.incident_id,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20"
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      <span>Run AI Auto-Fix</span>
                    </button>
                  )}
                </div>

                {loadingAnalysis ? (
                  <div className="flex items-center gap-2 py-4 text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                    <span>Loading diagnostics...</span>
                  </div>
                ) : analysis ? (
                  <div className="space-y-3 rounded-lg border border-indigo-500/25 bg-indigo-500/5 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-indigo-200">Diagnostic Report</span>
                      <span className="rounded bg-surface-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                        {analysis.analyzer_mode || analysis.analysis_source || 'rule_engine'} •{' '}
                        {Math.round((analysis.confidence || 0) * 100)}%
                      </span>
                    </div>

                    <div>
                      <p className="font-medium text-slate-300">Possible Root Causes</p>
                      <ul className="mt-1 list-disc space-y-1 pl-4 text-slate-400">
                        {(analysis.possible_causes || []).map((cause) => (
                          <li key={cause}>{cause}</li>
                        ))}
                      </ul>
                    </div>

                    <div>
                      <p className="font-medium text-slate-300">Recommended Actions</p>
                      <ul className="mt-1 list-disc space-y-1 pl-4 text-emerald-300/90">
                        {(analysis.recommended_actions || []).map((act) => (
                          <li key={act}>{act}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : (
                  <p className="rounded-lg border border-slate-800/80 bg-surface-950/50 p-3 text-slate-400">
                    Click <strong className="text-slate-200">Analyze Root Cause</strong> to evaluate metrics, container exit codes, and health probes.
                  </p>
                )}

                {selectedIncident.repair_attempts?.length > 0 && (
                  <div className="space-y-2 rounded-lg border border-slate-800 bg-surface-950/70 p-3">
                    <p className="font-semibold text-slate-200">
                      AI Auto-Fix Repair Attempts ({selectedIncident.repair_attempts.length})
                    </p>
                    <div className="space-y-1.5">
                      {selectedIncident.repair_attempts.map((att) => (
                        <div
                          key={att.attempt_id}
                          className="rounded border border-slate-800 bg-surface-900 px-2.5 py-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-indigo-300">
                              {att.isolated_branch}
                            </span>
                            <StatusBadge
                              variant={
                                att.status === 'APPROVED_APPLIED'
                                  ? 'healthy'
                                  : att.status === 'VALIDATION_FAILED'
                                    ? 'offline'
                                    : 'checking'
                              }
                              label={att.status}
                            />
                          </div>
                          <p className="mt-1 text-slate-400">{att.summary}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedIncident.status !== 'RESOLVED' ? (
                  <div className="space-y-2 border-t border-slate-800/80 pt-3">
                    <label
                      htmlFor="resolution-notes"
                      className="block font-medium text-slate-300"
                    >
                      Resolution Notes
                    </label>
                    <textarea
                      id="resolution-notes"
                      rows={2}
                      value={resolutionNotes}
                      onChange={(e) => setResolutionNotes(e.target.value)}
                      placeholder="Document corrective action taken..."
                      className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleResolve(selectedIncident.incident_id)}
                      disabled={resolvingId === selectedIncident.incident_id}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>
                        {resolvingId === selectedIncident.incident_id
                          ? 'Resolving...'
                          : 'Mark Incident Resolved'}
                      </span>
                    </button>
                  </div>
                ) : (
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-3 text-emerald-200">
                    <p className="font-semibold">Resolved</p>
                    <p className="mt-0.5 text-emerald-300/90">
                      {selectedIncident.resolution_notes || 'Closed cleanly.'}
                    </p>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
