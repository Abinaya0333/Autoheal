from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.models.application import Application
from app.schemas.application import (
    ApplicationListResponse,
    ApplicationResponse,
    CloneRepositoryRequest,
    CloneRepositoryResponse,
    RegisterApplicationRequest,
    ValidateRepositoryRequest,
    ValidateRepositoryResponse,
)
from app.services.github_service import (
    BranchNotFoundError,
    GitCloneError,
    GitNetworkError,
    RepositoryInaccessibleError,
    RepositoryValidationError,
    check_repository_accessibility,
    cleanup_workspace,
    clone_repository,
    parse_github_url,
    validate_branch_name,
    verify_cloned_workspace,
)

router = APIRouter(prefix="/applications", tags=["applications"])

_SERVICE_ERROR_STATUS = {
    RepositoryValidationError: status.HTTP_400_BAD_REQUEST,
    RepositoryInaccessibleError: status.HTTP_404_NOT_FOUND,
    BranchNotFoundError: status.HTTP_404_NOT_FOUND,
    GitNetworkError: status.HTTP_502_BAD_GATEWAY,
    GitCloneError: status.HTTP_500_INTERNAL_SERVER_ERROR,
}


def _raise_http_for_git_error(exc: Exception) -> None:
    http_status = _SERVICE_ERROR_STATUS.get(type(exc), status.HTTP_500_INTERNAL_SERVER_ERROR)
    raise HTTPException(status_code=http_status, detail=str(exc)) from exc


@router.post(
    "/validate",
    response_model=ValidateRepositoryResponse,
    summary="Validate a public GitHub repository URL and accessibility",
)
def validate_repository(
    payload: ValidateRepositoryRequest,
    settings: Settings = Depends(get_settings),
) -> ValidateRepositoryResponse:
    """Validate GitHub HTTPS URL format, extract owner/name, and verify remote accessibility."""
    try:
        parsed = parse_github_url(payload.repository_url)
        requested_branch = validate_branch_name(payload.branch_name)
        accessibility = check_repository_accessibility(
            parsed,
            settings,
            branch_name=requested_branch,
        )
    except (
        RepositoryValidationError,
        RepositoryInaccessibleError,
        BranchNotFoundError,
        GitNetworkError,
    ) as exc:
        _raise_http_for_git_error(exc)

    return ValidateRepositoryResponse(
        valid=True,
        accessible=True,
        repository_url=parsed.canonical_url,
        repository_owner=parsed.owner,
        repository_name=parsed.name,
        default_branch=accessibility.default_branch,
        requested_branch=requested_branch,
        branch_valid=True,
        message="Public GitHub repository is valid and accessible.",
    )


@router.post(
    "/clone",
    response_model=CloneRepositoryResponse,
    summary="Clone a validated public GitHub repository into an isolated workspace",
)
def clone_application_repository(
    payload: CloneRepositoryRequest,
    settings: Settings = Depends(get_settings),
) -> CloneRepositoryResponse:
    """Clone a public GitHub repository into a unique, isolated workspace directory."""
    try:
        result = clone_repository(
            payload.repository_url,
            settings,
            branch_name=payload.branch_name,
        )
    except (
        RepositoryValidationError,
        RepositoryInaccessibleError,
        BranchNotFoundError,
        GitNetworkError,
        GitCloneError,
    ) as exc:
        _raise_http_for_git_error(exc)

    return CloneRepositoryResponse(
        application_id=result.application_id,
        application_name=result.application_name,
        repository_url=result.repository_url,
        repository_owner=result.repository_owner,
        repository_name=result.repository_name,
        branch_name=result.branch_name,
        cloned=True,
        message="Repository cloned into an isolated workspace.",
    )


@router.post(
    "",
    response_model=ApplicationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Register a cloned GitHub application",
)
def register_application(
    payload: RegisterApplicationRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Application:
    """Persist metadata for a successfully cloned repository and mark status READY."""
    try:
        parsed = parse_github_url(payload.repository_url)
        branch = validate_branch_name(payload.branch_name)
    except RepositoryValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if not branch:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid branch name is required for application registration.",
        )

    if not verify_cloned_workspace(settings, payload.application_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No cloned workspace was found for the provided application ID.",
        )

    existing = db.scalar(
        select(Application).where(
            (Application.id == payload.application_id)
            | (
                (Application.repository_url == parsed.canonical_url)
                & (Application.branch_name == branch)
            )
        )
    )
    if existing is not None:
        if existing.id != payload.application_id:
            cleanup_workspace(settings, payload.application_id)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An application for this repository and branch is already registered.",
        )

    app_name = (payload.application_name or "").strip() or parsed.name

    application = Application(
        id=payload.application_id,
        application_name=app_name,
        repository_url=parsed.canonical_url,
        repository_name=parsed.name,
        repository_owner=parsed.owner,
        branch_name=branch,
        status="READY",
    )

    db.add(application)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An application for this repository and branch is already registered.",
        ) from exc

    db.refresh(application)
    return application


@router.get(
    "",
    response_model=ApplicationListResponse,
    summary="List registered applications",
)
def list_applications(db: Session = Depends(get_db)) -> ApplicationListResponse:
    """Retrieve all registered applications ordered newest first."""
    items = list(
        db.scalars(select(Application).order_by(Application.created_at.desc())).all()
    )
    return ApplicationListResponse(items=items, total=len(items))


@router.get(
    "/{application_id}",
    response_model=ApplicationResponse,
    summary="Get registered application details",
)
def get_application(application_id: str, db: Session = Depends(get_db)) -> Application:
    """Retrieve details for a single registered application by ID."""
    application = db.get(Application, application_id)
    if application is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found.",
        )
    return application
