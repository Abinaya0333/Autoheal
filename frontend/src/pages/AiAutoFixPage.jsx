import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileCode2,
  GitBranch,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '../components/Card';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import {
  analyzeWithAutoFix,
  approveAutoFixSession,
  getMonitoringToken,
  listApplications,
  listAutoFixSessions,
  rejectAutoFixSession,
  setMonitoringToken,
} from '../services/api';

const SESSION_BADGE = {
  AWAITING_APPROVAL: { variant: 'checking', label: 'AWAITING APPROVAL' },
  APPROVED_APPLIED: { variant: 'healthy', label: 'APPROVED & APPLIED' },
  VALIDATION_FAILED: { variant: 'offline', label: 'VALIDATION FAILED' },
  REJECTED: { variant: 'neutral', label: 'DISCARDED' },
};

const DEFAULT_EACCES_LOGS = `[Step 1/6] FROM node:20-alpine
[Step 2/6] WORKDIR /app
[Step 3/6] USER 1000:1000
[Step 4/6] COPY package*.json ./
[Step 5/6] RUN npm ci --ignore-scripts --no-audit --no-fund
npm error code EACCES
npm error syscall mkdir
npm error path /app/node_modules
npm error Error: EACCES: permission denied, mkdir '/app/node_modules'`;

const DEFAULT_EACCES_DOCKERFILE = `FROM node:20-alpine
WORKDIR /app
USER 1000:1000
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
CMD ["npm", "start"]`;

function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : date.toLocaleString();
}

export default function AiAutoFixPage({ onToast, autoFixContext, onClearAutoFixContext }) {
  const [tokenInput, setTokenInput] = useState(() => getMonitoringToken());
  const [authRequired, setAuthRequired] = useState(false);

  const [applications, setApplications] = useState([]);
  const [selectedAppId, setSelectedAppId] = useState('');
  const [sessions, setSessions] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    awaiting_approval: 0,
    applied: 0,
    validation_failed: 0,
    rejected: 0,
  });
  const [engineConfig, setEngineConfig] = useState({
    ai_autofix_model: 'gemini-4-hydrogen',
    ai_provider_configured: false,
  });
  const [selectedSession, setSelectedSession] = useState(null);

  const [customMode, setCustomMode] = useState(false);
  const [customLogs, setCustomLogs] = useState(DEFAULT_EACCES_LOGS);
  const [customDockerfile, setCustomDockerfile] = useState(DEFAULT_EACCES_DOCKERFILE);
  const [diffMode, setDiffMode] = useState('unified');

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [confirmApproveOpen, setConfirmApproveOpen] = useState(false);
  const [error, setError] = useState(null);

  const loadData = useCallback(async (signal) => {
    setError(null);
    try {
      const [appResp, sessResp] = await Promise.all([
        listApplications(signal),
        listAutoFixSessions(signal),
      ]);
      setAuthRequired(false);
      const appItems = Array.isArray(appResp?.items) ? appResp.items : [];
      setApplications(appItems);
      setSelectedAppId((prev) => {
        if (prev && appItems.some((a) => a.id === prev)) return prev;
        return appItems[0]?.id || '';
      });

      const sessItems = Array.isArray(sessResp?.items) ? sessResp.items : [];
      setSessions(sessItems);
      setSummary(
        sessResp?.summary || {
          total: sessItems.length,
          awaiting_approval: 0,
          applied: 0,
          validation_failed: 0,
          rejected: 0,
        }
      );
      if (sessResp?.config) setEngineConfig(sessResp.config);
      setSelectedSession((prev) => {
        if (prev && sessItems.some((s) => s.session_id === prev.session_id)) {
          return sessItems.find((s) => s.session_id === prev.session_id);
        }
        return sessItems[0] || null;
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (err.status === 401) {
        setAuthRequired(true);
        setError('Authentication required. Enter your MONITORING_API_TOKEN.');
      } else {
        setError(err.message || 'Failed to load AI Auto-Fix data.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  // Trigger automatically if navigated from a failed build or open incident
  useEffect(() => {
    if (!autoFixContext || authRequired) return;
    const payload = { ...autoFixContext };
    onClearAutoFixContext?.();

    setRunning(true);
    analyzeWithAutoFix(payload)
      .then(async (res) => {
        await loadData();
        if (res?.session) setSelectedSession(res.session);
        onToast?.({
          type: res?.session?.validation_summary?.all_passed ? 'success' : 'error',
          title: 'AI Auto-Fix Analysis Complete',
          message: `${res?.session?.error_category}: ${res?.session?.status}`,
        });
      })
      .catch((err) => {
        setError(err.message || 'AI Auto-Fix analysis failed.');
      })
      .finally(() => setRunning(false));
  }, [autoFixContext, authRequired, loadData, onClearAutoFixContext, onToast]);

  async function handleSaveToken(event) {
    event.preventDefault();
    setMonitoringToken(tokenInput);
    setLoading(true);
    await loadData();
  }

  async function handleRunScenario(scenario) {
    setRunning(true);
    setError(null);
    try {
      const res = await analyzeWithAutoFix({
        application_id: selectedAppId || undefined,
        scenario,
      });
      await loadData();
      if (res?.session) setSelectedSession(res.session);
      onToast?.({
        type: 'success',
        title: 'Root Cause & Patch Validated',
        message: `Prepared minimal non-root fix on branch ${res.session.isolated_branch}. Review diff and approve.`,
      });
    } catch (err) {
      setError(err.message || 'AI Auto-Fix analysis failed.');
      onToast?.({
        type: 'error',
        title: 'Auto-Fix Failed',
        message: err.message || 'Unable to run AI Auto-Fix analysis.',
      });
    } finally {
      setRunning(false);
    }
  }

  async function handleRunCustom(event) {
    event.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const res = await analyzeWithAutoFix({
        application_id: selectedAppId || undefined,
        build_logs: customLogs,
        dockerfile_content: customDockerfile,
      });
      await loadData();
      if (res?.session) setSelectedSession(res.session);
      onToast?.({
        type: res?.session?.validation_summary?.all_passed ? 'success' : 'error',
        title: 'Custom Log Analysis Complete',
        message: res?.session?.validation_summary?.all_passed
          ? `Patch validated on ${res.session.isolated_branch}. Awaiting approval.`
          : 'Proposed patch failed validation and was automatically discarded.',
      });
    } catch (err) {
      setError(err.message || 'AI Auto-Fix analysis failed.');
    } finally {
      setRunning(false);
    }
  }

  async function handleConfirmApprove() {
    if (!selectedSession) return;
    setApproving(true);
    setError(null);
    try {
      const res = await approveAutoFixSession(selectedSession.session_id, true);
      setConfirmApproveOpen(false);
      await loadData();
      if (res?.session) setSelectedSession(res.session);
      onToast?.({
        type: 'success',
        title: 'Patch Merged & Rebuilt',
        message: res?.rebuild
          ? `Rebuild ${res.rebuild.build_status} (${res.rebuild.image_tag}). Incident marked RESOLVED.`
          : 'Patch merged cleanly into registered workspace.',
      });
    } catch (err) {
      setError(err.message || 'Approval failed.');
      onToast?.({
        type: 'error',
        title: 'Approval Failed',
        message: err.message || 'Unable to merge patch.',
      });
    } finally {
      setApproving(false);
    }
  }

  async function handleReject() {
    if (!selectedSession) return;
    setRejecting(true);
    setError(null);
    try {
      const res = await rejectAutoFixSession(
        selectedSession.session_id,
        'Discarded by operator after diff review.'
      );
      await loadData();
      if (res?.session) setSelectedSession(res.session);
      onToast?.({
        type: 'success',
        title: 'Patch Discarded',
        message: `Preserved original repository; discarded ${selectedSession.isolated_branch}.`,
      });
    } catch (err) {
      setError(err.message || 'Discard failed.');
    } finally {
      setRejecting(false);
    }
  }

  if (authRequired) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader
          title="AI Auto-Fix Authentication"
          description="Provide your configured MONITORING_API_TOKEN to run isolated repair sessions and approve patches."
          action={<StatusBadge variant="accent" label="Protected" showDot={false} />}
        />
        <CardContent>
          <form onSubmit={handleSaveToken} className="space-y-4">
            <div>
              <label
                htmlFor="autofix-token"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Monitoring API Token
              </label>
              <input
                id="autofix-token"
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
        <span>Loading AI Auto-Fix repair sessions...</span>
      </div>
    );
  }

  const activeBadge = selectedSession
    ? SESSION_BADGE[selectedSession.status] || SESSION_BADGE.AWAITING_APPROVAL
    : null;

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Overview Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={Wrench}
          label="Total Repair Sessions"
          value={String(summary.total ?? 0)}
          caption={`Model: ${engineConfig.ai_autofix_model}`}
        />
        <StatCard
          icon={Sparkles}
          label="Awaiting Approval"
          value={String(summary.awaiting_approval ?? 0)}
          caption="Validated in isolated branch; ready to review"
          badge={
            summary.awaiting_approval > 0 ? (
              <StatusBadge variant="checking" label="Review" />
            ) : null
          }
        />
        <StatCard
          icon={CheckCircle2}
          label="Approved & Applied"
          value={String(summary.applied ?? 0)}
          caption="Merged & rebuilt cleanly with non-root verification"
        />
        <StatCard
          icon={ShieldCheck}
          label="Validation Guard"
          value={String((summary.validation_failed ?? 0) + (summary.rejected ?? 0))}
          caption="Failed or rejected patches safely discarded"
        />
      </div>

      {/* Trigger & First Test Case Launcher */}
      <Card>
        <CardHeader
          title="AI Deployment Error Detection & Repair Launcher"
          description="Analyze failed Docker/npm/Python/runtime logs inside an isolated temporary Git branch without modifying the main repository."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                variant={engineConfig.ai_provider_configured ? 'healthy' : 'accent'}
                label={
                  engineConfig.ai_provider_configured
                    ? `Gemini SDK (${engineConfig.ai_autofix_model})`
                    : 'Deterministic + Isolated Sandbox'
                }
                showDot={engineConfig.ai_provider_configured}
              />
              <button
                type="button"
                onClick={() => loadData()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-950 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Refresh</span>
              </button>
            </div>
          }
        />
        <CardContent className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {applications.length > 0 && (
              <select
                aria-label="Target application for AI Auto-Fix"
                value={selectedAppId}
                onChange={(e) => setSelectedAppId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              >
                {applications.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.application_name} ({app.branch_name})
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={running}
              onClick={() => handleRunScenario('EACCES_NODE_MODULES')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>Run Test Case: EACCES /app/node_modules</span>
            </button>

            <button
              type="button"
              disabled={running}
              onClick={() => handleRunScenario('PYTHON_DEPENDENCY_ERROR')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-950 px-3 py-2 font-medium text-slate-200 hover:border-slate-600 disabled:opacity-50"
            >
              <Bot className="h-3.5 w-3.5 text-indigo-400" />
              <span>Test Python Pip Permission Fix</span>
            </button>

            <button
              type="button"
              onClick={() => setCustomMode((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface-950 px-3 py-2 font-medium text-slate-300 hover:text-white"
            >
              <Terminal className="h-3.5 w-3.5 text-slate-400" />
              <span>{customMode ? 'Hide Custom Log Analyzer' : 'Analyze Custom Build Logs'}</span>
            </button>
          </div>

          {customMode && (
            <form
              onSubmit={handleRunCustom}
              className="grid grid-cols-1 gap-4 rounded-lg border border-slate-800 bg-surface-950/70 p-4 lg:grid-cols-2"
            >
              <div>
                <label className="mb-1.5 block font-medium text-slate-300">
                  Docker / npm / Python Build Logs
                </label>
                <textarea
                  rows={7}
                  required
                  value={customLogs}
                  onChange={(e) => setCustomLogs(e.target.value)}
                  className="w-full rounded-lg border border-slate-700/80 bg-black/50 p-3 font-mono text-[11px] text-slate-200 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div className="flex flex-col">
                <label className="mb-1.5 block font-medium text-slate-300">
                  Current Dockerfile / Manifest Content
                </label>
                <textarea
                  rows={7}
                  value={customDockerfile}
                  onChange={(e) => setCustomDockerfile(e.target.value)}
                  className="w-full flex-1 rounded-lg border border-slate-700/80 bg-black/50 p-3 font-mono text-[11px] text-slate-200 focus:border-indigo-500 focus:outline-none"
                />
                <div className="mt-3 flex justify-end">
                  <button
                    type="submit"
                    disabled={running}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{running ? 'Analyzing in Sandbox...' : 'Diagnose & Validate Patch'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Active Repair Session Inspection & Approval */}
      {!selectedSession ? (
        <EmptyState
          icon={Wrench}
          stageLabel="AI Auto-Fix Ready"
          title="No Repair Sessions Recorded Yet"
          description="Click 'Run Test Case: EACCES /app/node_modules' above or trigger AI Auto-Fix from any failed build to inspect root-cause diagnostics, isolated validation checks, and before/after diffs."
        />
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          {/* Structured Root-Cause Report & Validation */}
          <div className="space-y-6 xl:col-span-1">
            <Card>
              <CardHeader
                title="Structured Root-Cause Report"
                description={`Session ${selectedSession.session_id.slice(0, 8)} • ${selectedSession.analyzer_mode}`}
                action={activeBadge && <StatusBadge variant={activeBadge.variant} label={activeBadge.label} />}
              />
              <CardContent className="space-y-3 text-xs">
                {selectedSession.ai_error && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-amber-200">
                    Upstream AI notice: {selectedSession.ai_error}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-2.5">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400">
                      Error Category
                    </span>
                    <p className="mt-1 font-mono font-semibold text-rose-300">
                      {selectedSession.error_category}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-2.5">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400">
                      Confidence Score
                    </span>
                    <p className="mt-1 font-mono tabular-nums font-semibold text-emerald-300">
                      {Math.round((selectedSession.confidence_score || 0) * 100)}%
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400">
                    Failure Stage
                  </span>
                  <p className="mt-1 font-mono text-slate-200">{selectedSession.failure_stage}</p>
                </div>

                <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-3">
                  <span className="text-[10px] uppercase tracking-wider text-rose-300">
                    Error Message
                  </span>
                  <p className="mt-1 font-mono text-rose-200">{selectedSession.error_message}</p>
                </div>

                <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400">
                    Root Cause
                  </span>
                  <p className="mt-1 leading-relaxed text-slate-300">
                    {selectedSession.root_cause}
                  </p>
                </div>

                <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400">
                    Recommended Fix
                  </span>
                  <p className="mt-1 leading-relaxed text-emerald-300/90">
                    {selectedSession.recommended_fix}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/70 p-3">
                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-slate-400">
                      Affected Files
                    </span>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(selectedSession.affected_files || []).map((f) => (
                        <span
                          key={f}
                          className="rounded border border-slate-700 bg-surface-900 px-2 py-0.5 font-mono text-[11px] text-indigo-300"
                        >
                          {f}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400">
                      Isolated Branch
                    </span>
                    <p className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-slate-200">
                      <GitBranch className="h-3 w-3 text-indigo-400" />
                      {selectedSession.isolated_branch}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Security & Rebuild Validation Card */}
            <Card>
              <CardHeader
                title="Sandbox Validation & Security Checks"
                description="Verified inside isolated temp branch before any merge."
                action={
                  <StatusBadge
                    variant={selectedSession.validation_summary?.all_passed ? 'healthy' : 'offline'}
                    label={selectedSession.validation_summary?.all_passed ? 'PASSED' : 'FAILED'}
                  />
                }
              />
              <CardContent className="space-y-2.5 text-xs">
                {(selectedSession.validation_summary?.checks || []).map((chk) => (
                  <div
                    key={chk.name}
                    className={`rounded-lg border p-2.5 ${
                      chk.passed
                        ? 'border-emerald-500/20 bg-emerald-500/5'
                        : 'border-rose-500/30 bg-rose-500/10'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-medium text-slate-100">
                      {chk.passed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                      )}
                      <span>{chk.name}</span>
                    </div>
                    <p className="mt-1 pl-5 text-[11px] text-slate-400">{chk.details}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* Before / After Diff + Captured Logs + User Approval Controls */}
          <div className="space-y-6 xl:col-span-2">
            <Card>
              <CardHeader
                title="Proposed Patch — Before / After Diff"
                description="Main repository remains untouched until you explicitly approve merging this validated patch."
                action={
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDiffMode('unified')}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                        diffMode === 'unified'
                          ? 'bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-500/40'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Unified Diff
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiffMode('split')}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                        diffMode === 'split'
                          ? 'bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-500/40'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Before / After
                    </button>
                  </div>
                }
              />
              <CardContent className="space-y-4">
                {(selectedSession.patches || []).map((patch) => (
                  <div
                    key={patch.file_path}
                    className="overflow-hidden rounded-lg border border-slate-800 bg-black/50"
                  >
                    <div className="flex items-center justify-between border-b border-slate-800 bg-surface-950 px-3.5 py-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-200">
                        <FileCode2 className="h-3.5 w-3.5 text-indigo-400" />
                        {patch.file_path}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {patch.change_type}
                      </span>
                    </div>

                    {diffMode === 'unified' ? (
                      <div className="max-h-96 overflow-auto font-mono text-[11px] leading-relaxed">
                        {(patch.diff_lines || []).map((line, idx) => (
                          <div
                            key={`${idx}-${line.content}`}
                            className={`flex px-3 py-0.5 ${
                              line.type === 'add'
                                ? 'bg-emerald-500/15 text-emerald-200'
                                : line.type === 'remove'
                                  ? 'bg-rose-500/15 text-rose-200'
                                  : 'text-slate-400'
                            }`}
                          >
                            <span className="w-8 shrink-0 select-none text-right opacity-50">
                              {line.oldLine ?? ''}
                            </span>
                            <span className="w-8 shrink-0 select-none pr-2 text-right opacity-50">
                              {line.newLine ?? ''}
                            </span>
                            <span className="w-4 shrink-0 select-none font-bold">
                              {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                            </span>
                            <span className="whitespace-pre">{line.content}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 divide-y divide-slate-800 md:grid-cols-2 md:divide-x md:divide-y-0">
                        <div className="p-3">
                          <p className="mb-1.5 font-mono text-[10px] font-semibold uppercase text-rose-300">
                            Before (Original)
                          </p>
                          <pre className="max-h-80 overflow-auto font-mono text-[11px] text-slate-300">
                            {patch.original_content || '(new file)'}
                          </pre>
                        </div>
                        <div className="p-3">
                          <p className="mb-1.5 font-mono text-[10px] font-semibold uppercase text-emerald-300">
                            After (Validated Non-Root Fix)
                          </p>
                          <pre className="max-h-80 overflow-auto font-mono text-[11px] text-emerald-200">
                            {patch.patched_content}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {/* Approval Action Gate */}
                {selectedSession.status === 'AWAITING_APPROVAL' && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-indigo-500/30 bg-indigo-500/10 p-3.5 text-xs">
                    <div className="flex items-start gap-2 text-indigo-200">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <div>
                        <p className="font-semibold">User Approval Required Before Merging</p>
                        <p className="mt-0.5 text-indigo-200/80">
                          Review the before/after diff and sandbox checks. Approving merges the patch from{' '}
                          <code className="font-mono">{selectedSession.isolated_branch}</code> and runs a clean rebuild.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={rejecting || approving}
                        onClick={handleReject}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{rejecting ? 'Discarding...' : 'Discard Patch'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={approving || rejecting}
                        onClick={() => setConfirmApproveOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Approve, Merge & Rebuild</span>
                      </button>
                    </div>
                  </div>
                )}

                {selectedSession.status === 'VALIDATION_FAILED' && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
                    <p className="font-semibold">Patch Automatically Discarded</p>
                    <p className="mt-0.5">{selectedSession.discarded_reason}</p>
                  </div>
                )}

                {selectedSession.status === 'APPROVED_APPLIED' && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
                    <p className="font-semibold">Approved, Merged & Recorded in Incident History</p>
                    <p className="mt-0.5 text-emerald-300/90">
                      Applied on {formatTimestamp(selectedSession.applied_at)} • Linked Incident:{' '}
                      <span className="font-mono">{selectedSession.incident_id?.slice(0, 8)}</span>
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Captured Complete Build Logs */}
            <Card>
              <CardHeader
                title="Captured Build / Failure Logs"
                description="Full build output inspected to identify the exact failing stage."
                action={<Terminal className="h-4 w-4 text-indigo-400" />}
              />
              <CardContent>
                <pre className="max-h-52 overflow-auto rounded-lg border border-slate-800 bg-black/50 p-3.5 font-mono text-[11px] leading-relaxed text-slate-300">
                  {(selectedSession.captured_logs || []).join('\n') || 'No log lines captured.'}
                </pre>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* Repair Sessions History Table */}
      {sessions.length > 0 && (
        <Card>
          <CardHeader
            title="AI Auto-Fix Repair History"
            description="Every isolated repair attempt linked to incident intelligence."
          />
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800/80 bg-surface-950/60 uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Session</th>
                    <th className="px-4 py-2.5 font-medium">Application</th>
                    <th className="px-4 py-2.5 font-medium">Category</th>
                    <th className="px-4 py-2.5 font-medium">Branch</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Confidence</th>
                    <th className="px-4 py-2.5 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {sessions.map((sess) => {
                    const badge = SESSION_BADGE[sess.status] || SESSION_BADGE.AWAITING_APPROVAL;
                    const isSelected = selectedSession?.session_id === sess.session_id;
                    return (
                      <tr
                        key={sess.session_id}
                        onClick={() => setSelectedSession(sess)}
                        className={`cursor-pointer hover:bg-surface-850/50 ${
                          isSelected ? 'bg-indigo-500/10' : ''
                        }`}
                      >
                        <td className="px-4 py-3 font-mono text-slate-200">
                          {sess.session_id.slice(0, 8)}...
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-100">
                          {sess.application_name}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-300">
                          {sess.error_category}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-400">
                          {sess.isolated_branch}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge variant={badge.variant} label={badge.label} />
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-emerald-300">
                          {Math.round((sess.confidence_score || 0) * 100)}%
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                          {formatTimestamp(sess.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <ConfirmModal
        open={confirmApproveOpen}
        tone="accent"
        title="Approve & Merge AI Auto-Fix Patch"
        description={
          selectedSession
            ? `Merge the validated patch from '${selectedSession.isolated_branch}' into ${selectedSession.application_name}'s workspace, trigger a clean rebuild, and resolve incident ${selectedSession.incident_id?.slice(0, 8)}?`
            : 'Approve patch?'
        }
        confirmLabel="Approve, Merge & Rebuild"
        busy={approving}
        onConfirm={handleConfirmApprove}
        onCancel={() => setConfirmApproveOpen(false)}
      />
    </div>
  );
}
