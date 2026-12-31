import httpx

from .conftest import StartServer


def test_healthy_when_postgres_and_redis_answer(start_server: StartServer) -> None:
    response = httpx.get(f"{start_server().url}/healthz")

    assert response.status_code == 200
    assert response.json() == {"postgres": True, "redis": True}


def test_unhealthy_without_postgres(start_server: StartServer) -> None:
    server = start_server(WAYPOINT_DATABASE_URL="postgresql://waypoint@127.0.0.1:1/waypoint")

    response = httpx.get(f"{server.url}/healthz", timeout=10)

    assert response.status_code == 503
    assert response.json() == {"postgres": False, "redis": True}


def test_still_healthy_without_redis(start_server: StartServer) -> None:
    """The server takes and stores operations all the same, so nobody should be sent elsewhere."""
    server = start_server(WAYPOINT_REDIS_URL="redis://127.0.0.1:1")

    response = httpx.get(f"{server.url}/healthz", timeout=10)

    assert response.status_code == 200
    assert response.json() == {"postgres": True, "redis": False}
