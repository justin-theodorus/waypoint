"""The Compose stack with several servers behind one address, and what watches them."""

import contextlib
import os
import signal
import subprocess
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest

from .conftest import STOP_SIGNALS, Address, SignedInUser, create_signed_in_users
from .sync_client import Connection, ack_of, create_trip, join_trip, relay_of

pytestmark = pytest.mark.containers

ROOT = Path(__file__).parents[2]
SERVERS = 2
MAX_CONNECTIONS = 40
ACCEPTED = '"WebSocket /api/sync" [accepted]'
LINKED = "Messages from other servers get through"
LINK_TIMEOUT_SECONDS = 15
DASHBOARD_TIMEOUT_SECONDS = 40
TRACED_STEPS = {
    *("accept operations", "check", "persist", "acknowledge", "send to a connection"),
    *("send to other servers", "take from another server"),
}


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
        _compose(env, "build")
        # Docker goes on creating containers after `up` is killed, and `down` would miss those.
        with _delay_stop_signals():
            _compose(env, "up", "--detach", "--wait", "--wait-timeout", "120")
        address = _compose(env, "port", "proxy", "80").strip()
        yield Stack(url=f"http://{address}", env=env)
    finally:
        with _delay_stop_signals():
            # pytest shows this when a test fails.
            watched = "server", "proxy", "prometheus", "tempo"
            print(_compose(env, "logs", "--no-color", *watched, check=False))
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


def test_the_dashboards_show_every_metric_and_a_full_trace(stack: Stack) -> None:
    grafana = httpx.Client(base_url=f"http://{stack.compose('port', 'grafana', '3000').strip()}")
    queries = [target["expr"] for target in _read_targets(grafana, "waypoint")]
    [traces, *_] = [target["query"] for target in _read_targets(grafana, "waypoint-traces")]
    ada = stack.create_user()
    trip_id = create_trip(stack, ada)

    with (
        _join_on_every_server(stack, ada, trip_id) as connections,
        join_trip(stack, ada, trip_id) as lagging,
    ):
        deadline = time.monotonic() + DASHBOARD_TIMEOUT_SECONDS
        while missing := [each for each in queries if not _has_values(grafana, each)]:
            assert time.monotonic() < deadline, f"there is nothing to show for {missing}"
            # Everything again each time, because an increase shows only from the second reading on.
            # The edits come from each in turn: the proxy may have given each its own server, and
            # then only one of them is on the same server as the connection that is lagging.
            for author in connections:
                _check_edit_reaches([each for each in connections if each is not author], author)
            for is_reconnect in (False, True):
                with join_trip(stack, ada, trip_id, is_reconnect=is_reconnect):
                    pass
            # Once it is told what is stored, it asks as if messages between servers had been lost.
            while lagging.receive_any()["type"] != "vector":
                pass
            lagging.send({"type": "vector", "version_vector": {}})

        for name in ("waypoint_rooms", "waypoint_connections"):
            assert len(_query(grafana, name)) == SERVERS

        while not _has_full_trace(grafana, traces, connections=len(connections)):
            assert time.monotonic() < deadline, "no trace shows every step"
            time.sleep(1)


def test_metrics_and_traces_are_not_reachable_from_outside(stack: Stack) -> None:
    for path in ("/metrics", "/v1/traces", "/api/search"):
        assert httpx.get(f"{stack.url}{path}").status_code == 404
    ports = stack.compose("ps", "--format", "{{.Ports}}", "server", "prometheus", "tempo")
    assert "->" not in ports, "one of them is published"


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


def _read_targets(grafana: httpx.Client, dashboard: str) -> list[dict[str, str]]:
    response = grafana.get(f"/api/dashboards/uid/{dashboard}")
    assert response.status_code == 200, response.text
    panels = response.json()["dashboard"]["panels"]
    return [target for panel in panels for target in panel["targets"]]


def _has_full_trace(grafana: httpx.Client, query: str, connections: int) -> bool:
    """Whether a trace leads from accepting operations to this many connections on every server."""
    tempo = "/api/datasources/proxy/uid/tempo/api"
    found = grafana.get(f"{tempo}/search", params={"q": query.replace("$longer_than", "0ms")})
    # Tempo refuses while it is starting.
    if found.status_code != 200:
        return False
    for each in found.json().get("traces") or []:
        servers = grafana.get(f"{tempo}/traces/{each['traceID']}").json()["batches"]
        spans = [
            span for server in servers for scope in server["scopeSpans"] for span in scope["spans"]
        ]
        names = [span["name"] for span in spans]
        ids = {span["spanId"] for span in spans}
        roots = [span for span in spans if span.get("parentSpanId") not in ids]
        if (
            set(names) == TRACED_STEPS
            and names.count("send to a connection") == connections
            and [span["name"] for span in roots] == ["accept operations"]
            and len({str(server["resource"]) for server in servers}) == SERVERS
        ):
            return True
    return False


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
    # An earlier edit may come twice, if a comparison found it before Redis had passed it on.
    while author.receive() != ack_of(day):
        pass
    for other in others:
        while other.receive() != relay_of(day):
            pass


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


@contextlib.contextmanager
def _delay_stop_signals() -> Iterator[None]:
    signal.pthread_sigmask(signal.SIG_BLOCK, STOP_SIGNALS)
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_UNBLOCK, STOP_SIGNALS)


def _compose(env: dict[str, str], *args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["docker", "compose", *args],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        # Keeps Ctrl+C in a terminal away from it.
        process_group=0,
    )
    if check:
        assert result.returncode == 0, result.stderr
    return result.stdout
