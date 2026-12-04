import asyncio

import httpx

from app.main import app


async def _get(path: str) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        return await client.get(path)


def test_health_endpoint() -> None:
    response = asyncio.run(_get("/api/health"))
    assert response.status_code == 200
    assert response.json() == {
        "status": "healthy",
        "service": "auto-heal-cloud",
    }


def test_not_found_returns_structured_error() -> None:
    response = asyncio.run(_get("/api/nonexistent-route"))
    assert response.status_code == 404
    body = response.json()
    assert body["error"]["type"] == "http_error"
    assert body["error"]["status_code"] == 404
