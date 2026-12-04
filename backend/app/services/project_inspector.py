import json
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

MAX_MANIFEST_BYTES = 512 * 1024  # 512 KB cap for static manifest parsing

_NODE_STACK_HINTS = (
    ("next", "Next.js"),
    ("vite", "Vite"),
    ("react", "React"),
    ("express", "Express"),
    ("fastify", "Fastify"),
    ("@nestjs/core", "NestJS"),
    ("vue", "Vue"),
)

_PYTHON_STACK_HINTS = (
    ("fastapi", "FastAPI"),
    ("django", "Django"),
    ("flask", "Flask"),
    ("starlette", "Starlette"),
    ("uvicorn", "Uvicorn"),
)


@dataclass(frozen=True)
class BuildConfiguration:
    """Validated build execution plan derived strictly from supported manifests."""

    framework: str
    package_manager: str
    base_image: str
    install_args: list[str]
    build_args: Optional[list[str]] = None
    requires_build_step: bool = False
    start_args: Optional[list[str]] = None


@dataclass
class ProjectInspectionResult:
    """Structured result of static repository inspection."""

    supported: bool
    detected_framework: str
    package_manager: Optional[str]
    install_command: Optional[str]
    build_command: Optional[str]
    requires_build_step: bool
    detected_files: list[str] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    build_config: Optional[BuildConfiguration] = None


def _safe_workspace_file(workspace_dir: Path, filename: str) -> Optional[Path]:
    """Return path only if it is a regular non-symlink file inside workspace_dir."""
    candidate = workspace_dir / filename
    if not candidate.exists() or candidate.is_symlink():
        return None
    resolved = candidate.resolve()
    if not resolved.is_relative_to(workspace_dir.resolve()) or not resolved.is_file():
        return None
    return resolved


def _read_text_capped(path: Path) -> str:
    raw = path.read_bytes()
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ValueError(f"{path.name} exceeds maximum allowed size ({MAX_MANIFEST_BYTES} bytes).")
    return raw.decode("utf-8")


def _detect_node_project(
    workspace_dir: Path,
    detected_files: list[str],
    has_dockerfile: bool,
    has_python_files: bool,
) -> ProjectInspectionResult:
    warnings: list[str] = []
    errors: list[str] = []

    if has_python_files:
        warnings.append("Both Node.js and Python manifests were found; selected Node.js.")
    if has_dockerfile:
        warnings.append("Dockerfile detected, but Stage 2 uses managed Node.js build containers.")

    pkg_path = _safe_workspace_file(workspace_dir, "package.json")
    try:
        pkg_data = json.loads(_read_text_capped(pkg_path))
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
        return ProjectInspectionResult(
            supported=False,
            detected_framework="nodejs",
            package_manager=None,
            install_command=None,
            build_command=None,
            requires_build_step=False,
            detected_files=detected_files,
            metadata={"has_dockerfile": has_dockerfile},
            warnings=warnings,
            errors=[f"Invalid package.json: {exc}"],
            build_config=None,
        )

    if not isinstance(pkg_data, dict):
        return ProjectInspectionResult(
            supported=False,
            detected_framework="nodejs",
            package_manager=None,
            install_command=None,
            build_command=None,
            requires_build_step=False,
            detected_files=detected_files,
            metadata={"has_dockerfile": has_dockerfile},
            warnings=warnings,
            errors=["package.json root must be a JSON object."],
            build_config=None,
        )

    deps = pkg_data.get("dependencies") if isinstance(pkg_data.get("dependencies"), dict) else {}
    dev_deps = (
        pkg_data.get("devDependencies")
        if isinstance(pkg_data.get("devDependencies"), dict)
        else {}
    )
    scripts = pkg_data.get("scripts") if isinstance(pkg_data.get("scripts"), dict) else {}
    all_dep_names = set(deps.keys()) | set(dev_deps.keys())

    lockfiles = [
        name
        for name in ("pnpm-lock.yaml", "yarn.lock", "package-lock.json")
        if name in detected_files
    ]
    if len(lockfiles) > 1:
        warnings.append(f"Multiple lockfiles detected ({', '.join(lockfiles)}); using {lockfiles[0]}.")

    if not all_dep_names and not lockfiles:
        errors.append(
            "Missing dependency configuration: package.json declares no dependencies and no lockfile was found."
        )
        return ProjectInspectionResult(
            supported=False,
            detected_framework="nodejs",
            package_manager=None,
            install_command=None,
            build_command=None,
            requires_build_step=False,
            detected_files=detected_files,
            metadata={
                "name": pkg_data.get("name"),
                "version": pkg_data.get("version"),
                "has_dockerfile": has_dockerfile,
            },
            warnings=warnings,
            errors=errors,
            build_config=None,
        )

    primary_lock = lockfiles[0] if lockfiles else None
    if primary_lock == "pnpm-lock.yaml":
        package_manager = "pnpm"
        install_args = [
            "sh",
            "-c",
            "mkdir -p /tmp/bin && corepack enable --install-directory /tmp/bin && PATH=/tmp/bin:$PATH pnpm install --frozen-lockfile --ignore-scripts",
        ]
        install_cmd_display = "pnpm install --frozen-lockfile --ignore-scripts"
    elif primary_lock == "yarn.lock":
        package_manager = "yarn"
        install_args = ["yarn", "install", "--frozen-lockfile", "--ignore-scripts"]
        install_cmd_display = "yarn install --frozen-lockfile --ignore-scripts"
    elif primary_lock == "package-lock.json":
        package_manager = "npm"
        install_args = ["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"]
        install_cmd_display = "npm ci --ignore-scripts --no-audit --no-fund"
    else:
        package_manager = "npm"
        install_args = ["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"]
        install_cmd_display = "npm install --ignore-scripts --no-audit --no-fund"
        warnings.append("No Node.js lockfile found; falling back to npm install.")

    has_build_script = isinstance(scripts.get("build"), str) and bool(scripts["build"].strip())
    if has_build_script:
        if package_manager == "pnpm":
            build_args = ["sh", "-c", "PATH=/tmp/bin:$PATH pnpm run build"]
            build_cmd_display = "pnpm run build"
        elif package_manager == "yarn":
            build_args = ["yarn", "build"]
            build_cmd_display = "yarn build"
        else:
            build_args = ["npm", "run", "build"]
            build_cmd_display = "npm run build"
    else:
        build_args = None
        build_cmd_display = None
        warnings.append("No 'build' script found in package.json; only dependency installation will run.")

    detected_stack = [label for pkg_name, label in _NODE_STACK_HINTS if pkg_name in all_dep_names]

    has_start_script = isinstance(scripts.get("start"), str) and bool(scripts["start"].strip())
    if has_start_script:
        if package_manager == "pnpm":
            start_args: Optional[list[str]] = ["sh", "-c", "PATH=/tmp/bin:$PATH pnpm run start"]
        elif package_manager == "yarn":
            start_args = ["yarn", "start"]
        else:
            start_args = ["npm", "run", "start"]
    else:
        entry_file = next(
            (
                candidate
                for candidate in ("server.js", "index.js", "app.js", "src/index.js", "src/server.js")
                if _safe_workspace_file(workspace_dir, candidate) is not None
            ),
            None,
        )
        if entry_file:
            start_args = ["node", entry_file]
        elif "vite" in all_dep_names and has_build_script:
            start_args = ["npx", "--no-install", "vite", "preview", "--host", "0.0.0.0", "--port", "8080"]
        else:
            start_args = None

    metadata = {
        "name": pkg_data.get("name"),
        "version": pkg_data.get("version"),
        "engines": pkg_data.get("engines") if isinstance(pkg_data.get("engines"), dict) else None,
        "detected_stack": detected_stack,
        "dependency_count": len(all_dep_names),
        "script_names": sorted(str(k) for k in scripts.keys()),
        "has_dockerfile": has_dockerfile,
        "has_start_command": start_args is not None,
    }

    return ProjectInspectionResult(
        supported=True,
        detected_framework="nodejs",
        package_manager=package_manager,
        install_command=install_cmd_display,
        build_command=build_cmd_display,
        requires_build_step=has_build_script,
        detected_files=detected_files,
        metadata=metadata,
        warnings=warnings,
        errors=[],
        build_config=BuildConfiguration(
            framework="nodejs",
            package_manager=package_manager,
            base_image="node:20-alpine",
            install_args=install_args,
            build_args=build_args,
            requires_build_step=has_build_script,
            start_args=start_args,
        ),
    )


def _parse_requirements_lines(req_path: Path) -> list[str]:
    text = _read_text_capped(req_path)
    lines: list[str] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        lines.append(stripped)
    return lines


def _detect_python_project(
    workspace_dir: Path,
    detected_files: list[str],
    has_dockerfile: bool,
) -> ProjectInspectionResult:
    warnings: list[str] = []
    if has_dockerfile:
        warnings.append("Dockerfile detected, but Stage 2 uses managed Python build containers.")

    req_path = _safe_workspace_file(workspace_dir, "requirements.txt")
    pyproject_path = _safe_workspace_file(workspace_dir, "pyproject.toml")

    req_entries: list[str] = []
    if req_path is not None:
        try:
            req_entries = _parse_requirements_lines(req_path)
        except (UnicodeDecodeError, ValueError) as exc:
            return ProjectInspectionResult(
                supported=False,
                detected_framework="python",
                package_manager=None,
                install_command=None,
                build_command=None,
                requires_build_step=False,
                detected_files=detected_files,
                metadata={"has_dockerfile": has_dockerfile},
                warnings=warnings,
                errors=[f"Failed to read requirements.txt: {exc}"],
                build_config=None,
            )

    pyproject_data: dict[str, Any] = {}
    if pyproject_path is not None:
        try:
            pyproject_data = tomllib.loads(_read_text_capped(pyproject_path))
        except (UnicodeDecodeError, ValueError, tomllib.TOMLDecodeError) as exc:
            return ProjectInspectionResult(
                supported=False,
                detected_framework="python",
                package_manager=None,
                install_command=None,
                build_command=None,
                requires_build_step=False,
                detected_files=detected_files,
                metadata={"has_dockerfile": has_dockerfile},
                warnings=warnings,
                errors=[f"Invalid pyproject.toml: {exc}"],
                build_config=None,
            )

    project_section = (
        pyproject_data.get("project")
        if isinstance(pyproject_data.get("project"), dict)
        else {}
    )
    poetry_section = (
        pyproject_data.get("tool", {}).get("poetry")
        if isinstance(pyproject_data.get("tool"), dict)
        and isinstance(pyproject_data.get("tool", {}).get("poetry"), dict)
        else {}
    )

    pep621_deps = (
        project_section.get("dependencies")
        if isinstance(project_section.get("dependencies"), list)
        else []
    )
    poetry_deps = (
        {
            k: v
            for k, v in poetry_section.get("dependencies", {}).items()
            if k.lower() != "python"
        }
        if isinstance(poetry_section.get("dependencies"), dict)
        else {}
    )

    if not req_entries and not pep621_deps and not poetry_deps:
        return ProjectInspectionResult(
            supported=False,
            detected_framework="python",
            package_manager=None,
            install_command=None,
            build_command=None,
            requires_build_step=False,
            detected_files=detected_files,
            metadata={
                "name": project_section.get("name") or poetry_section.get("name"),
                "has_dockerfile": has_dockerfile,
            },
            warnings=warnings,
            errors=[
                "Missing dependency configuration: requirements.txt has no dependencies and pyproject.toml defines no dependencies."
            ],
            build_config=None,
        )

    if req_entries:
        package_manager = "pip"
        install_args = [
            "pip",
            "install",
            "--no-cache-dir",
            "--target",
            "/tmp/pydeps",
            "-r",
            "requirements.txt",
        ]
        install_cmd_display = "pip install --no-cache-dir -r requirements.txt"
    elif poetry_deps and not pep621_deps:
        package_manager = "poetry"
        return ProjectInspectionResult(
            supported=False,
            detected_framework="python",
            package_manager="poetry",
            install_command=None,
            build_command=None,
            requires_build_step=False,
            detected_files=detected_files,
            metadata={
                "name": poetry_section.get("name"),
                "version": poetry_section.get("version"),
                "has_dockerfile": has_dockerfile,
            },
            warnings=warnings,
            errors=[
                "Poetry-only pyproject.toml detected without requirements.txt; export requirements.txt or use PEP 621 [project] dependencies."
            ],
            build_config=None,
        )
    else:
        package_manager = "pip"
        install_args = [
            "pip",
            "install",
            "--no-cache-dir",
            "--target",
            "/tmp/pydeps",
            ".",
        ]
        install_cmd_display = "pip install --no-cache-dir ."

    combined_dep_text = " ".join(req_entries + [str(d) for d in pep621_deps]).lower()
    detected_stack = [label for pkg, label in _PYTHON_STACK_HINTS if pkg in combined_dep_text]

    if any(pkg in combined_dep_text for pkg in ("fastapi", "uvicorn")):
        if _safe_workspace_file(workspace_dir, "app/main.py") is not None:
            start_args: Optional[list[str]] = [
                "python",
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "0.0.0.0",
                "--port",
                "8080",
            ]
        elif _safe_workspace_file(workspace_dir, "main.py") is not None:
            start_args = [
                "python",
                "-m",
                "uvicorn",
                "main:app",
                "--host",
                "0.0.0.0",
                "--port",
                "8080",
            ]
        else:
            start_args = None
    else:
        py_entry = next(
            (
                candidate
                for candidate in ("app.py", "main.py", "server.py")
                if _safe_workspace_file(workspace_dir, candidate) is not None
            ),
            None,
        )
        start_args = ["python", py_entry] if py_entry else None

    metadata = {
        "name": project_section.get("name") or poetry_section.get("name"),
        "version": project_section.get("version") or poetry_section.get("version"),
        "requires_python": project_section.get("requires-python"),
        "detected_stack": detected_stack,
        "dependency_count": len(req_entries) if req_entries else len(pep621_deps),
        "has_dockerfile": has_dockerfile,
        "has_start_command": start_args is not None,
    }

    return ProjectInspectionResult(
        supported=True,
        detected_framework="python",
        package_manager=package_manager,
        install_command=install_cmd_display,
        build_command=None,
        requires_build_step=False,
        detected_files=detected_files,
        metadata=metadata,
        warnings=warnings,
        errors=[],
        build_config=BuildConfiguration(
            framework="python",
            package_manager=package_manager,
            base_image="python:3.12-slim",
            install_args=install_args,
            build_args=None,
            requires_build_step=False,
            start_args=start_args,
        ),
    )


def inspect_workspace(workspace_dir: Path) -> ProjectInspectionResult:
    """Inspect a cloned repository directory statically without executing repository code."""
    candidate_names = (
        "package.json",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "requirements.txt",
        "pyproject.toml",
        "Dockerfile",
    )
    detected_files = [
        name for name in candidate_names if _safe_workspace_file(workspace_dir, name) is not None
    ]

    has_dockerfile = "Dockerfile" in detected_files
    has_node = "package.json" in detected_files
    has_python = ("requirements.txt" in detected_files) or ("pyproject.toml" in detected_files)

    if has_node:
        return _detect_node_project(
            workspace_dir=workspace_dir,
            detected_files=detected_files,
            has_dockerfile=has_dockerfile,
            has_python_files=has_python,
        )

    if has_python:
        return _detect_python_project(
            workspace_dir=workspace_dir,
            detected_files=detected_files,
            has_dockerfile=has_dockerfile,
        )

    errors = [
        "Unsupported repository: no package.json, requirements.txt, or pyproject.toml found."
    ]
    if has_dockerfile:
        errors = [
            "Unsupported repository: Dockerfile-only repositories are not supported in Stage 2 (Node.js and Python manifests are supported)."
        ]

    return ProjectInspectionResult(
        supported=False,
        detected_framework="unsupported",
        package_manager=None,
        install_command=None,
        build_command=None,
        requires_build_step=False,
        detected_files=detected_files,
        metadata={"has_dockerfile": has_dockerfile},
        warnings=[],
        errors=errors,
        build_config=None,
    )
