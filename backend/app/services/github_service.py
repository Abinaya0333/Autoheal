import os
import re
import shutil
import stat
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
from urllib.parse import urlsplit

from app.core.config import Settings

# Strict GitHub identifier patterns
_OWNER_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$")
_REPO_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_BRANCH_FORBIDDEN_CHARS = set("~^:?*[\\")


class RepositoryValidationError(Exception):
    """Raised when a repository URL or branch name fails format validation."""


class RepositoryInaccessibleError(Exception):
    """Raised when a GitHub repository does not exist or is private/inaccessible."""


class BranchNotFoundError(Exception):
    """Raised when a requested branch does not exist on the remote repository."""


class GitNetworkError(Exception):
    """Raised when GitHub cannot be reached due to network or timeout issues."""


class GitCloneError(Exception):
    """Raised when repository cloning fails or times out."""


@dataclass(frozen=True)
class ParsedGitHubRepo:
    owner: str
    name: str
    canonical_url: str
    clone_url: str


@dataclass(frozen=True)
class RepoAccessibilityResult:
    parsed: ParsedGitHubRepo
    default_branch: Optional[str]
    branches: list[str]


@dataclass(frozen=True)
class CloneWorkspaceResult:
    application_id: str
    application_name: str
    repository_url: str
    repository_owner: str
    repository_name: str
    branch_name: str


def _safe_git_env() -> dict[str, str]:
    """Build a non-interactive environment that never prompts for or leaks credentials."""
    env = os.environ.copy()
    env.update(
        {
            "GIT_TERMINAL_PROMPT": "0",
            "GCM_INTERACTIVE": "never",
            "GIT_ASKPASS": "",
            "SSH_ASKPASS": "",
        }
    )
    return env


def _handle_remove_readonly(func, path, _exc_info) -> None:
    """Ensure read-only Git pack files on Windows can be removed during cleanup."""
    try:
        os.chmod(path, stat.S_IWRITE)
        func(path)
    except OSError:
        pass


def _cleanup_directory(target_dir: Path) -> None:
    if target_dir.exists():
        shutil.rmtree(target_dir, onerror=_handle_remove_readonly)


def parse_github_url(raw_url: str) -> ParsedGitHubRepo:
    """Validate and normalize a public GitHub HTTPS repository URL."""
    if not isinstance(raw_url, str):
        raise RepositoryValidationError("Repository URL must be a string.")

    cleaned = raw_url.strip()
    if not cleaned:
        raise RepositoryValidationError("Repository URL is required.")

    if "\\" in cleaned or any(ord(ch) < 32 for ch in cleaned):
        raise RepositoryValidationError("Repository URL contains invalid characters.")

    parsed = urlsplit(cleaned)

    if parsed.scheme.lower() != "https":
        raise RepositoryValidationError(
            "Only HTTPS GitHub repository URLs are supported (e.g. https://github.com/owner/repo)."
        )

    if parsed.username or parsed.password:
        raise RepositoryValidationError("Repository URL must not include embedded credentials.")

    if not parsed.hostname or parsed.hostname.lower() != "github.com":
        raise RepositoryValidationError("Only github.com repository URLs are permitted.")

    try:
        port = parsed.port
    except ValueError as exc:
        raise RepositoryValidationError("Repository URL contains an invalid port.") from exc

    if port is not None:
        raise RepositoryValidationError("Custom ports are not permitted in GitHub repository URLs.")

    if parsed.query or parsed.fragment:
        raise RepositoryValidationError("Repository URL must not contain query parameters or fragments.")

    path = parsed.path.strip("/")
    if not path:
        raise RepositoryValidationError("Repository URL must include owner and repository name.")

    segments = path.split("/")
    if len(segments) != 2:
        raise RepositoryValidationError(
            "Repository URL must follow the format https://github.com/<owner>/<repository>."
        )

    owner, repo_part = segments
    if owner in {".", ".."} or repo_part in {".", ".."}:
        raise RepositoryValidationError("Repository URL contains invalid path segments.")

    if not _OWNER_RE.match(owner):
        raise RepositoryValidationError("Invalid GitHub repository owner name.")

    repo_name = repo_part[:-4] if repo_part.endswith(".git") else repo_part
    if not repo_name or repo_name in {".", ".."} or repo_name.endswith(".git"):
        raise RepositoryValidationError("Invalid GitHub repository name.")

    if not _REPO_RE.match(repo_name):
        raise RepositoryValidationError("GitHub repository name contains unsupported characters.")

    canonical_url = f"https://github.com/{owner}/{repo_name}"
    return ParsedGitHubRepo(
        owner=owner,
        name=repo_name,
        canonical_url=canonical_url,
        clone_url=f"{canonical_url}.git",
    )


def validate_branch_name(branch_name: Optional[str]) -> Optional[str]:
    """Validate an optional Git branch name against safe ref rules."""
    if branch_name is None:
        return None

    cleaned = branch_name.strip()
    if not cleaned:
        return None

    if len(cleaned) > 255:
        raise RepositoryValidationError("Branch name exceeds maximum length of 255 characters.")

    if cleaned.startswith("-") or cleaned.startswith("/") or cleaned.endswith("/"):
        raise RepositoryValidationError("Invalid branch name format.")

    if cleaned.startswith(".") or cleaned.endswith(".") or cleaned.endswith(".lock"):
        raise RepositoryValidationError("Invalid branch name format.")

    if ".." in cleaned or "//" in cleaned or "@{" in cleaned:
        raise RepositoryValidationError("Branch name contains disallowed sequence.")

    for ch in cleaned:
        if ord(ch) < 32 or ord(ch) == 127 or ch.isspace() or ch in _BRANCH_FORBIDDEN_CHARS:
            raise RepositoryValidationError("Branch name contains invalid characters.")

    return cleaned


def _classify_git_stderr(stderr: str) -> str:
    lower = (stderr or "").lower()
    if any(
        token in lower
        for token in (
            "could not resolve host",
            "unable to access",
            "failed to connect",
            "connection timed out",
            "timed out",
            "network is unreachable",
            "ssl",
        )
    ):
        return "network"
    if any(
        token in lower
        for token in (
            "repository not found",
            "not found",
            "authentication failed",
            "could not read username",
            "access denied",
            "terminal prompts disabled",
        )
    ):
        return "inaccessible"
    if "remote branch" in lower and "not found" in lower:
        return "branch_not_found"
    if "did not match any file" in lower or "not found in upstream" in lower:
        return "branch_not_found"
    return "unknown"


def check_repository_accessibility(
    parsed: ParsedGitHubRepo,
    settings: Settings,
    branch_name: Optional[str] = None,
) -> RepoAccessibilityResult:
    """Verify public accessibility of a GitHub repository via non-interactive git ls-remote."""
    validated_branch = validate_branch_name(branch_name)
    timeout = min(settings.git_timeout_seconds, 25)

    cmd = [
        "git",
        "-c",
        "credential.helper=",
        "ls-remote",
        "--symref",
        "--",
        parsed.clone_url,
        "HEAD",
        "refs/heads/*",
    ]

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            shell=False,
            env=_safe_git_env(),
        )
    except subprocess.TimeoutExpired as exc:
        raise GitNetworkError("Timed out while verifying repository on GitHub.") from exc
    except OSError as exc:
        raise GitNetworkError("Git executable is unavailable on the server.") from exc

    if result.returncode != 0:
        kind = _classify_git_stderr(result.stderr)
        if kind == "network":
            raise GitNetworkError("Unable to reach GitHub due to a network error.")
        raise RepositoryInaccessibleError(
            "Repository was not found or is private/inaccessible."
        )

    default_branch: Optional[str] = None
    branches: list[str] = []

    for line in result.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("ref: refs/heads/") and line.endswith("\tHEAD"):
            ref_part = line.split("\t", 1)[0]
            default_branch = ref_part.removeprefix("ref: refs/heads/")
        elif "\trefs/heads/" in line:
            _, ref_name = line.split("\t", 1)
            branches.append(ref_name.removeprefix("refs/heads/"))

    if validated_branch and validated_branch not in branches:
        raise BranchNotFoundError(
            f"Branch '{validated_branch}' does not exist in {parsed.owner}/{parsed.name}."
        )

    return RepoAccessibilityResult(
        parsed=parsed,
        default_branch=default_branch or (branches[0] if branches else None),
        branches=branches,
    )


def _resolve_safe_workspace_dir(settings: Settings, application_id: str) -> Path:
    """Resolve and verify an isolated workspace path inside the configured workspace root."""
    try:
        parsed_uuid = str(uuid.UUID(application_id))
    except ValueError as exc:
        raise RepositoryValidationError("Invalid application workspace identifier.") from exc

    workspace_root = settings.resolved_workspace_root
    workspace_root.mkdir(parents=True, exist_ok=True)

    target_dir = (workspace_root / parsed_uuid).resolve()
    if not target_dir.is_relative_to(workspace_root) or target_dir == workspace_root:
        raise RepositoryValidationError("Invalid workspace path.")

    return target_dir


def resolve_workspace_dir(settings: Settings, application_id: str) -> Path:
    """Public helper returning the verified isolated workspace path for an application."""
    return _resolve_safe_workspace_dir(settings, application_id)


def verify_cloned_workspace(settings: Settings, application_id: str) -> bool:
    """Confirm that an application_id maps to an existing cloned workspace directory."""
    try:
        target_dir = _resolve_safe_workspace_dir(settings, application_id)
    except RepositoryValidationError:
        return False
    return target_dir.is_dir() and (target_dir / ".git").is_dir()


def cleanup_workspace(settings: Settings, application_id: str) -> None:
    """Safely remove an unregistered workspace directory."""
    try:
        target_dir = _resolve_safe_workspace_dir(settings, application_id)
    except RepositoryValidationError:
        return
    _cleanup_directory(target_dir)


def clone_repository(
    raw_url: str,
    settings: Settings,
    branch_name: Optional[str] = None,
) -> CloneWorkspaceResult:
    """Validate and safely shallow-clone a public GitHub repository into a controlled workspace."""
    parsed = parse_github_url(raw_url)
    validated_branch = validate_branch_name(branch_name)

    # Pre-flight accessibility & branch check ensures crisp error reporting before cloning.
    accessibility = check_repository_accessibility(parsed, settings, branch_name=validated_branch)

    application_id = str(uuid.uuid4())
    target_dir = _resolve_safe_workspace_dir(settings, application_id)
    if target_dir.exists():
        raise GitCloneError("Target workspace directory already exists.")

    cmd = [
        "git",
        "-c",
        "credential.helper=",
        "-c",
        "core.symlinks=false",
        "-c",
        "core.fsmonitor=false",
        "clone",
        "--depth",
        "1",
        "--no-recurse-submodules",
    ]
    if validated_branch:
        cmd.extend(["--branch", validated_branch, "--single-branch"])
    cmd.extend(["--", parsed.clone_url, str(target_dir)])

    try:
        clone_proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=settings.git_timeout_seconds,
            check=False,
            shell=False,
            env=_safe_git_env(),
        )
    except subprocess.TimeoutExpired as exc:
        _cleanup_directory(target_dir)
        raise GitCloneError("Repository cloning timed out.") from exc
    except OSError as exc:
        _cleanup_directory(target_dir)
        raise GitCloneError("Failed to invoke Git for repository cloning.") from exc

    if clone_proc.returncode != 0:
        _cleanup_directory(target_dir)
        kind = _classify_git_stderr(clone_proc.stderr)
        if kind == "network":
            raise GitNetworkError("Network error occurred while cloning repository.")
        if kind == "branch_not_found":
            raise BranchNotFoundError(
                f"Branch '{validated_branch}' could not be cloned from repository."
            )
        if kind == "inaccessible":
            raise RepositoryInaccessibleError(
                "Repository is inaccessible or requires authentication."
            )
        raise GitCloneError("Failed to clone repository into workspace.")

    resolved_branch = validated_branch or accessibility.default_branch
    if not resolved_branch:
        head_proc = subprocess.run(
            ["git", "-C", str(target_dir), "rev-parse", "--abbrev-ref", "HEAD"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
            shell=False,
            env=_safe_git_env(),
        )
        if head_proc.returncode == 0 and head_proc.stdout.strip():
            resolved_branch = head_proc.stdout.strip()
        else:
            resolved_branch = "main"

    return CloneWorkspaceResult(
        application_id=application_id,
        application_name=parsed.name,
        repository_url=parsed.canonical_url,
        repository_owner=parsed.owner,
        repository_name=parsed.name,
        branch_name=resolved_branch,
    )
