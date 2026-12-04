import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Boxes,
  CheckCircle2,
  Eye,
  GitBranch,
  GitFork,
  Hammer,
  Loader2,
  RefreshCw,
  Rocket,
  SearchCode,
  ShieldCheck,
} from 'lucide-react';
import ApplicationBuildPanel from '../components/ApplicationBuildPanel';
import ApplicationDeployPanel from '../components/ApplicationDeployPanel';
import ApplicationDetailsModal from '../components/ApplicationDetailsModal';
import { Card, CardContent, CardHeader } from '../components/Card';
import EmptyState from '../components/EmptyState';
import StatusBadge from '../components/StatusBadge';
import {
  buildApplication,
  cloneRepository,
  deleteDeployment,
  deployApplication,
  getApplicationDetails,
  getBuildDetails,
  getDeploymentDetails,
  inspectApplication,
  listApplicationBuilds,
  listApplicationDeployments,
  listApplications,
  registerApplication,
  restartDeployment,
  simulateApplicationBuildFailure,
  stopDeployment,
  validateRepository,
} from '../services/api';

function formatDate(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : date.toLocaleString();
}

export default function ApplicationsPage({ onToast, onOpenAutoFix }) {
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [branchName, setBranchName] = useState('');
  const [applicationName, setApplicationName] = useState('');

  const [validating, setValidating] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [notification, setNotification] = useState(null);

  const [applications, setApplications] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState(null);

  const [selectedApp, setSelectedApp] = useState(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Stage 2: Inspection & Build state
  const [activeBuildApp, setActiveBuildApp] = useState(null);
  const [inspection, setInspection] = useState(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState(null);

  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState(null);
  const [latestBuild, setLatestBuild] = useState(null);

  const [builds, setBuilds] = useState([]);
  const [loadingBuilds, setLoadingBuilds] = useState(false);
  const [buildsError, setBuildsError] = useState(null);

  // Stage 3: Deployment state
  const [deployments, setDeployments] = useState([]);
  const [selectedDeployment, setSelectedDeployment] = useState(null);
  const [loadingDeployments, setLoadingDeployments] = useState(false);
  const [deploymentsError, setDeploymentsError] = useState(null);
  const [deploying, setDeploying] = useState(false);
  const [deployError, setDeployError] = useState(null);
  const [actionInFlightId, setActionInFlightId] = useState(null);

  const loadBuilds = useCallback(async (applicationId, signal) => {
    if (!applicationId) return;
    setLoadingBuilds(true);
    setBuildsError(null);
    try {
      const data = await listApplicationBuilds(applicationId, signal);
      setBuilds(Array.isArray(data?.items) ? data.items : []);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setBuildsError(err.message || 'Unable to load build history.');
    } finally {
      setLoadingBuilds(false);
    }
  }, []);

  const loadDeployments = useCallback(async (applicationId, signal) => {
    if (!applicationId) return;
    setLoadingDeployments(true);
    setDeploymentsError(null);
    try {
      const data = await listApplicationDeployments(applicationId, signal);
      const items = Array.isArray(data?.items) ? data.items : [];
      setDeployments(items);
      setSelectedDeployment((prev) => {
        if (prev && items.some((d) => d.deployment_id === prev.deployment_id)) {
          return items.find((d) => d.deployment_id === prev.deployment_id) || items[0] || null;
        }
        return items[0] || null;
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setDeploymentsError(err.message || 'Unable to load deployment history.');
    } finally {
      setLoadingDeployments(false);
    }
  }, []);

  const selectAppForBuild = useCallback(
    (app) => {
      setActiveBuildApp(app);
      setInspection(null);
      setInspectError(null);
      setBuildError(null);
      setLatestBuild(null);
      setBuilds([]);
      setDeployError(null);
      setDeployments([]);
      setSelectedDeployment(null);
      if (app?.id) {
        loadBuilds(app.id);
        loadDeployments(app.id);
      }
    },
    [loadBuilds, loadDeployments]
  );

  const loadApplications = useCallback(async (signal) => {
    setLoadingList(true);
    setListError(null);
    try {
      const data = await listApplications(signal);
      const items = Array.isArray(data?.items) ? data.items : [];
      setApplications(items);
      setActiveBuildApp((prev) => {
        if (prev && items.some((item) => item.id === prev.id)) {
          return prev;
        }
        return items[0] || null;
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setListError(err.message || 'Unable to load applications from backend.');
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadApplications(controller.signal);
    return () => controller.abort();
  }, [loadApplications]);

  useEffect(() => {
    if (!activeBuildApp?.id) return;
    const controller = new AbortController();
    loadBuilds(activeBuildApp.id, controller.signal);
    loadDeployments(activeBuildApp.id, controller.signal);
    return () => controller.abort();
  }, [activeBuildApp?.id, loadBuilds, loadDeployments]);

  async function handleValidate(event) {
    event.preventDefault();
    setNotification(null);
    setValidationResult(null);
    setValidating(true);

    try {
      const result = await validateRepository({
        repositoryUrl,
        branchName: branchName.trim() || null,
      });
      setValidationResult({
        ok: true,
        data: result,
      });
      setNotification({
        type: 'success',
        title: 'Repository Validated',
        message: `${result.repository_owner}/${result.repository_name} is accessible (default branch: ${result.default_branch || 'unknown'}).`,
      });
    } catch (err) {
      setValidationResult({
        ok: false,
        message: err.message,
      });
      setNotification({
        type: 'error',
        title: 'Validation Failed',
        message: err.message,
      });
    } finally {
      setValidating(false);
    }
  }

  async function handleCloneAndRegister() {
    setNotification(null);
    setCloning(true);

    try {
      const cloned = await cloneRepository({
        repositoryUrl,
        branchName: branchName.trim() || null,
      });

      const registered = await registerApplication({
        applicationId: cloned.application_id,
        applicationName: applicationName.trim() || cloned.application_name,
        repositoryUrl: cloned.repository_url,
        branchName: cloned.branch_name,
      });

      setNotification({
        type: 'success',
        title: 'Repository Cloned & Registered',
        message: `${registered.application_name} (${registered.branch_name}) is registered with status ${registered.status}.`,
      });
      setValidationResult({
        ok: true,
        data: {
          repository_owner: cloned.repository_owner,
          repository_name: cloned.repository_name,
          repository_url: cloned.repository_url,
          default_branch: cloned.branch_name,
        },
      });
      setRepositoryUrl('');
      setBranchName('');
      setApplicationName('');
      await loadApplications();
      selectAppForBuild(registered);
    } catch (err) {
      setNotification({
        type: 'error',
        title: 'Clone or Registration Failed',
        message: err.message,
      });
    } finally {
      setCloning(false);
    }
  }

  async function handleViewDetails(applicationId) {
    setDetailsOpen(true);
    setSelectedApp(null);
    setDetailsError(null);
    setLoadingDetails(true);

    try {
      const data = await getApplicationDetails(applicationId);
      setSelectedApp(data);
    } catch (err) {
      setDetailsError(err.message || 'Unable to load application details.');
    } finally {
      setLoadingDetails(false);
    }
  }

  async function handleInspect(applicationId) {
    const target = applications.find((item) => item.id === applicationId);
    if (target && activeBuildApp?.id !== target.id) {
      selectAppForBuild(target);
    }
    setInspecting(true);
    setInspectError(null);

    try {
      const result = await inspectApplication(applicationId);
      setInspection(result);
      setNotification({
        type: result.supported ? 'success' : 'error',
        title: result.supported ? 'Project Inspection Complete' : 'Unsupported or Incomplete Project',
        message: result.supported
          ? `Detected ${result.detected_framework} (${result.package_manager}).`
          : result.errors?.[0] || 'Project is not supported by the build engine.',
      });
    } catch (err) {
      setInspectError(err.message || 'Failed to inspect project.');
      setNotification({
        type: 'error',
        title: 'Inspection Failed',
        message: err.message,
      });
    } finally {
      setInspecting(false);
    }
  }

  async function handleBuild(applicationId) {
    const target = applications.find((item) => item.id === applicationId);
    if (target && activeBuildApp?.id !== target.id) {
      selectAppForBuild(target);
    }
    setBuilding(true);
    setBuildError(null);

    try {
      const result = await buildApplication(applicationId);
      setLatestBuild(result);
      await loadBuilds(applicationId);

      if (result.build_status === 'SUCCESS') {
        setNotification({
          type: 'success',
          title: 'Application Build Succeeded',
          message: `Build ${result.build_id.slice(0, 8)} completed cleanly (${result.detected_framework}/${result.package_manager}).`,
        });
      } else {
        setNotification({
          type: 'error',
          title: 'Application Build Failed',
          message: result.build_error_summary || 'Build finished with FAILED status.',
        });
      }
    } catch (err) {
      setBuildError(err.message || 'Failed to execute application build.');
      setNotification({
        type: 'error',
        title: 'Build Request Failed',
        message: err.message,
      });
    } finally {
      setBuilding(false);
    }
  }

  async function handleSelectBuild(buildId) {
    try {
      const data = await getBuildDetails(buildId);
      setLatestBuild(data);
    } catch (err) {
      setBuildError(err.message || 'Unable to fetch build details.');
    }
  }

  async function handleSimulateBuildFailure(applicationId) {
    setBuilding(true);
    setBuildError(null);
    try {
      const res = await simulateApplicationBuildFailure(applicationId, 'EACCES_NODE_MODULES');
      if (res?.build) setLatestBuild(res.build);
      await loadBuilds(applicationId);
      onToast?.({
        type: 'error',
        title: 'Simulated Build Failure (EACCES)',
        message: 'Build failed with EACCES: permission denied, mkdir \'/app/node_modules\'. Ready for AI Auto-Fix.',
      });
    } catch (err) {
      setBuildError(err.message || 'Failed to simulate build failure.');
    } finally {
      setBuilding(false);
    }
  }

  async function handleDeploy(applicationId, buildId = null) {
    const target = applications.find((item) => item.id === applicationId);
    if (target && activeBuildApp?.id !== target.id) {
      selectAppForBuild(target);
    }
    setDeploying(true);
    setDeployError(null);

    try {
      const result = await deployApplication(applicationId, buildId);
      setSelectedDeployment(result);
      await loadDeployments(applicationId);

      if (result.deployment_status === 'RUNNING') {
        setNotification({
          type: 'success',
          title: 'Application Deployed',
          message: `Container is RUNNING on port ${result.assigned_port}.`,
        });
      } else {
        setNotification({
          type: 'error',
          title: 'Deployment Failed',
          message: result.deployment_error_summary || 'Container failed to start.',
        });
      }
    } catch (err) {
      setDeployError(err.message || 'Deployment request failed.');
      setNotification({
        type: 'error',
        title: 'Deployment Rejected',
        message: err.message,
      });
    } finally {
      setDeploying(false);
    }
  }

  async function handleStopDeployment(deploymentId) {
    if (!activeBuildApp?.id) return;
    setActionInFlightId(deploymentId);
    setDeployError(null);
    try {
      const updated = await stopDeployment(deploymentId);
      setSelectedDeployment(updated);
      await loadDeployments(activeBuildApp.id);
      setNotification({
        type: 'success',
        title: 'Deployment Stopped',
        message: `Container for ${deploymentId.slice(0, 8)} is now STOPPED.`,
      });
    } catch (err) {
      setDeployError(err.message);
      setNotification({
        type: 'error',
        title: 'Stop Failed',
        message: err.message,
      });
    } finally {
      setActionInFlightId(null);
    }
  }

  async function handleRestartDeployment(deploymentId) {
    if (!activeBuildApp?.id) return;
    setActionInFlightId(deploymentId);
    setDeployError(null);
    try {
      const updated = await restartDeployment(deploymentId);
      setSelectedDeployment(updated);
      await loadDeployments(activeBuildApp.id);
      setNotification({
        type: updated.deployment_status === 'RUNNING' ? 'success' : 'error',
        title: updated.deployment_status === 'RUNNING' ? 'Deployment Restarted' : 'Restart Failed',
        message:
          updated.deployment_status === 'RUNNING'
            ? `Deployment is RUNNING on port ${updated.assigned_port}.`
            : updated.deployment_error_summary || 'Container failed to restart.',
      });
    } catch (err) {
      setDeployError(err.message);
      setNotification({
        type: 'error',
        title: 'Restart Failed',
        message: err.message,
      });
    } finally {
      setActionInFlightId(null);
    }
  }

  async function handleDeleteDeployment(deploymentId) {
    if (!activeBuildApp?.id) return;
    setActionInFlightId(deploymentId);
    setDeployError(null);
    try {
      await deleteDeployment(deploymentId);
      setSelectedDeployment(null);
      await loadDeployments(activeBuildApp.id);
      setNotification({
        type: 'success',
        title: 'Deployment Removed',
        message: `Container and deployment record ${deploymentId.slice(0, 8)} removed.`,
      });
    } catch (err) {
      setDeployError(err.message);
      setNotification({
        type: 'error',
        title: 'Removal Failed',
        message: err.message,
      });
    } finally {
      setActionInFlightId(null);
    }
  }

  async function handleSelectDeployment(deploymentId) {
    try {
      const data = await getDeploymentDetails(deploymentId);
      setSelectedDeployment(data);
    } catch (err) {
      setDeployError(err.message || 'Unable to fetch deployment details.');
    }
  }

  const busy = validating || cloning;

  return (
    <div className="space-y-6">
      {notification && (
        <div
          role="alert"
          className={`flex items-start gap-3 rounded-xl border px-4 py-3.5 text-sm ${
            notification.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          {notification.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{notification.title}</p>
            <p className="mt-0.5 text-xs opacity-90">{notification.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="text-xs opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Repository Submission Card */}
      <Card>
        <CardHeader
          title="Register GitHub Repository"
          description="Validate a public GitHub HTTPS URL, clone it into an isolated workspace, and register it in PostgreSQL."
          action={<StatusBadge variant="accent" label="Stage 1" showDot={false} />}
        />
        <CardContent>
          <form onSubmit={handleValidate} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <label
                  htmlFor="repository-url"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  GitHub Repository URL <span className="text-rose-400">*</span>
                </label>
                <input
                  id="repository-url"
                  type="url"
                  required
                  value={repositoryUrl}
                  onChange={(e) => {
                    setRepositoryUrl(e.target.value);
                    setValidationResult(null);
                  }}
                  placeholder="https://github.com/owner/repository"
                  className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label
                  htmlFor="branch-name"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  Branch Name <span className="text-slate-500">(optional)</span>
                </label>
                <input
                  id="branch-name"
                  type="text"
                  value={branchName}
                  onChange={(e) => {
                    setBranchName(e.target.value);
                    setValidationResult(null);
                  }}
                  placeholder="Default branch"
                  className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div>
                <label
                  htmlFor="application-name"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  Application Name <span className="text-slate-500">(optional)</span>
                </label>
                <input
                  id="application-name"
                  type="text"
                  value={applicationName}
                  onChange={(e) => setApplicationName(e.target.value)}
                  placeholder="Defaults to repository name"
                  className="w-full rounded-lg border border-slate-700/80 bg-surface-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              <div className="flex flex-wrap items-end gap-3 lg:col-span-2">
                <button
                  type="submit"
                  disabled={busy || !repositoryUrl.trim()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-surface-850 px-4 py-2.5 text-sm font-medium text-slate-100 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {validating ? (
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-indigo-400" />
                  )}
                  <span>{validating ? 'Validating...' : 'Validate Repository'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleCloneAndRegister}
                  disabled={busy || !repositoryUrl.trim()}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cloning ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <GitFork className="h-4 w-4" />
                  )}
                  <span>{cloning ? 'Cloning & Registering...' : 'Clone Repository'}</span>
                </button>
              </div>
            </div>

            {validationResult && (
              <div
                className={`rounded-lg border px-4 py-3 text-xs ${
                  validationResult.ok
                    ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-300'
                    : 'border-rose-500/25 bg-rose-500/5 text-rose-300'
                }`}
              >
                {validationResult.ok ? (
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                    <span>
                      Owner:{' '}
                      <strong className="font-mono text-slate-100">
                        {validationResult.data.repository_owner}
                      </strong>
                    </span>
                    <span>
                      Repository:{' '}
                      <strong className="font-mono text-slate-100">
                        {validationResult.data.repository_name}
                      </strong>
                    </span>
                    <span>
                      Default Branch:{' '}
                      <strong className="font-mono text-slate-100">
                        {validationResult.data.default_branch || '—'}
                      </strong>
                    </span>
                  </div>
                ) : (
                  <p>{validationResult.message}</p>
                )}
              </div>
            )}
          </form>
        </CardContent>
      </Card>

      {/* Registered Applications List */}
      <Card>
        <CardHeader
          title="Registered Applications"
          description="Select an application to inspect manifests, build inside Docker, or deploy a running container."
          action={
            <button
              type="button"
              onClick={() => loadApplications()}
              disabled={loadingList}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-700 hover:bg-slate-800 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          }
        />

        <CardContent className="p-0">
          {loadingList ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span>Loading applications...</span>
            </div>
          ) : listError ? (
            <div className="p-5">
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
                <p className="font-medium">Unable to retrieve applications</p>
                <p className="mt-1 text-xs opacity-90">{listError}</p>
              </div>
            </div>
          ) : applications.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={Boxes}
                stageLabel="No Applications Yet"
                title="No Repositories Registered"
                description="Submit a public GitHub HTTPS URL above to validate, clone, and register your first application."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-800/80 bg-surface-950/60 text-xs uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-5 py-3 font-medium">Application</th>
                    <th className="px-5 py-3 font-medium">Repository</th>
                    <th className="px-5 py-3 font-medium">Branch</th>
                    <th className="px-5 py-3 font-medium">Status</th>
                    <th className="px-5 py-3 font-medium">Created</th>
                    <th className="px-5 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {applications.map((app) => {
                    const isSelected = activeBuildApp?.id === app.id;
                    return (
                      <tr
                        key={app.id}
                        onClick={() => selectAppForBuild(app)}
                        className={`cursor-pointer transition-colors hover:bg-surface-850/50 ${
                          isSelected ? 'bg-indigo-500/5' : ''
                        }`}
                      >
                        <td className="px-5 py-3.5 font-medium text-slate-100">
                          {app.application_name}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-slate-300">
                          {app.repository_owner}/{app.repository_name}
                        </td>
                        <td className="px-5 py-3.5">
                          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-300">
                            <GitBranch className="h-3.5 w-3.5 text-slate-500" />
                            {app.branch_name}
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          <StatusBadge variant="healthy" label={app.status} />
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-400">
                          {formatDate(app.created_at)}
                        </td>
                        <td
                          className="px-5 py-3.5 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleInspect(app.id)}
                              disabled={inspecting || building || deploying}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-surface-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-indigo-500/50 hover:text-indigo-300 disabled:opacity-50"
                            >
                              <SearchCode className="h-3.5 w-3.5" />
                              <span>Inspect</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleBuild(app.id)}
                              disabled={inspecting || building || deploying}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 disabled:opacity-50"
                            >
                              <Hammer className="h-3.5 w-3.5" />
                              <span>Build</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeploy(app.id)}
                              disabled={inspecting || building || deploying}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                            >
                              <Rocket className="h-3.5 w-3.5" />
                              <span>Deploy</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleViewDetails(app.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-surface-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600 hover:text-white"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>Details</span>
                            </button>
                          </div>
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

      {/* Stage 2: Build & Inspection Panel */}
      <ApplicationBuildPanel
        application={activeBuildApp}
        inspection={inspection}
        inspecting={inspecting}
        inspectError={inspectError}
        building={building}
        buildError={buildError}
        latestBuild={latestBuild || builds[0] || null}
        builds={builds}
        loadingBuilds={loadingBuilds}
        buildsError={buildsError}
        onInspect={handleInspect}
        onBuild={handleBuild}
        onRefreshBuilds={loadBuilds}
        onSelectBuild={handleSelectBuild}
        onSimulateFailure={handleSimulateBuildFailure}
        onOpenAutoFix={onOpenAutoFix}
      />

      {/* Stage 3: Deployment & Runtime Management Panel */}
      <ApplicationDeployPanel
        application={activeBuildApp}
        latestBuild={latestBuild || builds[0] || null}
        deployments={deployments}
        selectedDeployment={selectedDeployment}
        loadingDeployments={loadingDeployments}
        deploymentsError={deploymentsError}
        deploying={deploying}
        actionInFlightId={actionInFlightId}
        deployError={deployError}
        onDeploy={handleDeploy}
        onStop={handleStopDeployment}
        onRestart={handleRestartDeployment}
        onDelete={handleDeleteDeployment}
        onRefreshDeployments={loadDeployments}
        onSelectDeployment={handleSelectDeployment}
        onToast={onToast}
      />

      {detailsOpen && (
        <ApplicationDetailsModal
          application={selectedApp}
          loading={loadingDetails}
          error={detailsError}
          onClose={() => setDetailsOpen(false)}
        />
      )}
    </div>
  );
}
