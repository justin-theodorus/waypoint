import httpx
import pytest

from .conftest import StartServer


def test_healthy_when_postgres_and_redis_answer(start_server: StartServer) -> None:
    response = httpx.get(f"{start_server().url}/healthz")

    assert response.status_code == 200
    assert response.json() == {"postgres": True, "redis": True}


@pytest.mark.parametrize(
    ("variable", "url", "expected"),
    [
        (
            "WAYPOINT_DATABASE_URL",
            "postgresql://waypoint@127.0.0.1:1/waypoint",
            {"postgres": False, "redis": True},
        ),
        (
            "WAYPOINT_REDIS_URL",
            "redis://127.0.0.1:1",
            {"postgres": True, "redis": False},
        ),
    ],
)
def test_unhealthy_when_a_service_is_unreachable(
    start_server: StartServer, variable: str, url: str, expected: dict[str, bool]
) -> None:
    response = httpx.get(f"{start_server(**{variable: url}).url}/healthz", timeout=10)

    assert response.status_code == 503
    assert response.json() == expected
