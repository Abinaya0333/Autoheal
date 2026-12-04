from fastapi import APIRouter

router = APIRouter(tags=["health"])


@router.get("/health", summary="Service health check")
async def get_health() -> dict[str, str]:
    """Return service health status for AutoHealCloud."""
    return {
        "status": "healthy",
        "service": "auto-heal-cloud",
    }
