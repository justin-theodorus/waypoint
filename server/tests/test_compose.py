"""The Compose stack with several servers behind one address, and what watches them."""

import contextlib
import os
import subprocess
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest

from .conftest import Address, SignedInUser, create_signed_in_users
from .sync_client import Connection, ack_of, create_trip, join_trip, relay_of

ROOT = Path(__file__).parents[2]
SERVERS = 2
MAX_CONNECTIONS = 40
ACCEPTED = '"WebSocket /api/sync" [accepted]'
LINKED = "Messages from other servers get through"
LINK_TIMEOUT_SECONDS = 15
DASHBOARD_TIMEOUT_SECONDS = 40


@dataclass(frozen=True)
class Stack(Address):
    env: dict[str, str]

    def compose(self, *args: str) -> str:
        return _compose(self.env, *args)

    def servers(self) -> list[str]:
        """The container IDs of the running servers."""
        return self.compose("ps", "--quiet", "server").split()

    def create_user(self) -> SignedInUser:
        database = self.compose("port", "postgres", "5432").strip()
        env = {
            **self.env,
            "WAYPOINT_DATABASE_URL": f"postgresql://waypoint:waypoint@{database}/waypoint",
        }
        [user] = create_signed_in_users(env, 1)
        return user


@pytest.fixture(scope="module")
def stack() -> Iterator[Stack]:
    env = {
        **os.environ,
        "COMPOSE_PROJECT_NAME": f"waypoint-stack-{os.getpid()}",
        "COMPOSE_PROFILES": "servers,monitoring",
        # Docker picks free ones.
        "WAYPOINT_PORT": "0",
        "WAYPOINT_POSTGRES_PORT": "0",
        "WAYPOINT_REDIS_PORT": "0",
        "WAYPOINT_GRAFANA_PORT": "0",
        "WAYPOINT_SERVERS": str(SERVERS),
        "WAYPOINT_COMPARE_INTERVAL_SECONDS": "1",
        "WAYPOINT_REDIS_URL": "unused",
        "WAYPOINT_LOCAL": "1",
    }
    try:
        _compose(env, "up", "--build", "--detach", "--wait", "--wait-timeout", "120")
        address = _compose(env, "port", "proxy", "80").strip()
        yield Stack(url=f"http://{address}", env=env)
    finally:
        # pytest shows this when a test fails.
        print(_compose(env, "logs", "--no-color", "server", "proxy", "prometheus", check=False))
        _compose(env, "down", "--volumes", "--rmi", "local", "--timeout", "1", check=False)


def test_members_on_all_servers_edit_a_trip_live(stack: Stack) -> None:
    ada = stack.create_user()
    trip_id = create_trip(stack, ada)

    with _join_on_every_server(stack, ada, trip_id) as [author, *others]:
        _check_edit_reaches(others, author)


def test_a_browser_can_connect_through_the_address(stack: Stack) -> None:
    """The servers compare the page's address with the Host header, so that must be passed on."""
    ada = stack.create_user()

    with join_trip(stack, ada, create_trip(stack, ada), origin=stack.url) as connection:
        assert connection.role == "owner"


def test_editing_goes_on_while_redis_is_stopped(stack: Stack) -> None:
    ada = stack.create_user()
    trip_id = create_trip(stack, ada)

    with _join_on_every_server(stack, ada, trip_id) as [author, *others]:
        linked = {server: _count_in_log(server, LINKED) for server in stack.servers()}
        stack.compose("stop", "--timeout", "1", "redis")
        try:
            _check_edit_reaches(others, author)
        finally:
            stack.compose("up", "--detach", "--wait", "--no-deps", "redis")

        deadline = time.monotonic() + LINK_TIMEOUT_SECONDS
        while any(_count_in_log(server, LINKED) == count for server, count in linked.items()):
            assert time.monotonic() < deadline, "a server did not listen to Redis again"
            time.sleep(0.1)
        _check_edit_reaches(others, author)


def test_the_dashboard_shows_every_metric_of_every_server(stack: Stack) -> None:
    grafana = httpx.Client(base_url=f"http://{stack.compose('port', 'grafana', '3000').strip()}")
    dashboard = grafana.get("/api/dashboards/uid/waypoint").json()["dashboard"]
    queries = [target["expr"] for panel in dashboard["panels"] for target in panel["targets"]]
    ada = stack.create_user()
    trip_id = create_trip(stack, ada)

    with _join_on_every_server(stack, ada, trip_id) as [author, *others]:
        deadline = time.monotonic() + DASHBOARD_TIMEOUT_SECONDS
        while missing := [each for each in queries if not _has_values(grafana, each)]:
            assert time.monotonic() < deadline, f"there is nothing to show for {missing}"
            # Again each time, because an increase shows only from the second reading on.
            _check_edit_reaches(others, author)
            with join_trip(stack, ada, trip_id, is_reconnect=True):
                pass
            time.sleep(1)

        for name in ("waypoint_rooms", "waypoint_connections"):
            assert len(_query(grafana, name)) == SERVERS


def test_metrics_are_not_reachable_through_the_address(stack: Stack) -> None:
    assert httpx.get(f"{stack.url}/metrics").status_code == 404
    ports = stack.compose("ps", "--format", "{{.Ports}}", "server")
    assert "->" not in ports, "the servers themselves are published"


def test_members_of_a_killed_server_reconnect_to_another(stack: Stack) -> None:
    ada = stack.create_user()
    trip_id = create_trip(stack, ada)
    [killed, *_] = stack.servers()

    with _join_on_every_server(stack, ada, trip_id) as connections:
        days = []
        for connection in connections:
            days.append(connection.add_day())
            connection.send_operations(days[-1])
            while connection.receive() != ack_of(days[-1]):
                pass
        subprocess.run(["docker", "kill", killed], check=True, capture_output=True)

        for connection in connections:
            # At once, though the address still leads to the killed server for a moment.
            with join_trip(stack, ada, trip_id, connection.replica) as again:
                shown = [day.id for day in again.replica.trip().days]
                assert {day.id for day in days} <= set(shown)
                _check_edit_reaches([], again)


def _has_values(grafana: httpx.Client, query: str) -> bool:
    values = _query(grafana, query)
    return bool(values) and all(value > 0 for value in values)


def _query(grafana: httpx.Client, query: str) -> list[float]:
    """The values of a dashboard's query now, asked the way that the dashboard does."""
    response = grafana.get(
        "/api/datasources/proxy/uid/prometheus/api/v1/query",
        params={"query": query.replace("$__rate_interval", "1m")},
    )
    assert response.status_code == 200, response.text
    return [float(series["value"][1]) for series in response.json()["data"]["result"]]


def _check_edit_reaches(others: list[Connection], author: Connection) -> None:
    day = author.add_day()
    author.send_operations(day)
    assert author.receive() == ack_of(day)
    for other in others:
        assert other.receive() == relay_of(day)


@contextlib.contextmanager
def _join_on_every_server(
    stack: Stack, user: SignedInUser, trip_id: str
) -> Iterator[list[Connection]]:
    """Open connections until every server has one, because the proxy picks the server."""
    before = {server: _count_in_log(server, ACCEPTED) for server in stack.servers()}
    assert len(before) == SERVERS
    connections: list[Connection] = []
    with contextlib.ExitStack() as opened:
        while any(_count_in_log(server, ACCEPTED) == count for server, count in before.items()):
            assert len(connections) < MAX_CONNECTIONS, "a server gets no connections"
            connections.append(opened.enter_context(join_trip(stack, user, trip_id)))
        yield connections


def _count_in_log(server: str, text: str) -> int:
    logs = subprocess.run(["docker", "logs", server], capture_output=True, text=True, check=True)
    return (logs.stdout + logs.stderr).count(text)


def _compose(env: dict[str, str], *args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["docker", "compose", *args],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if check:
        assert result.returncode == 0, result.stderr
    return result.stdout
