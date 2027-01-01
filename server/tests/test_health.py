import contextlib
import json
import socket
import socketserver
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import psycopg
from redis import Redis
from waypoint_server.app import POSTGRES_CONNECTIONS
from waypoint_server.server_link import CHANNEL

from .conftest import CreateUsers, Server, SignedInUser, StartServer
from .sync_client import wait_for_blocked_connection

# As long as the real one, because it is swapped inside a message that says its length.
OWN_CHANNEL = CHANNEL[::-1]
DIE_TIMEOUT_SECONDS = 5
# Psycopg would wait for 130 seconds.
CONNECT_AGAIN_TIMEOUT_SECONDS = 15
REQUESTS_AT_ONCE = 3 * POSTGRES_CONNECTIONS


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


def test_alive_without_postgres_and_redis(start_server: StartServer) -> None:
    """Starting the server again would not bring them back, and would disconnect everyone."""
    server = start_server(
        WAYPOINT_DATABASE_URL="postgresql://waypoint@127.0.0.1:1/waypoint",
        WAYPOINT_REDIS_URL="redis://127.0.0.1:1",
    )

    assert httpx.get(f"{server.url}/livez").status_code == 200


def test_not_alive_once_its_background_work_has_ended(
    start_server: StartServer, redis_url: str
) -> None:
    with _redis_with_own_channel(redis_url) as own_redis_url:
        server = start_server(WAYPOINT_REDIS_URL=own_redis_url)
        server.wait_for_log("Messages from other servers get through")
        assert httpx.get(f"{server.url}/livez").status_code == 200

        unexpected = {"server": "other", "type": "recheck_access", "trip_id": [], "user_id": ""}
        with Redis.from_url(redis_url) as redis:
            assert redis.publish(OWN_CHANNEL, json.dumps(unexpected)) == 1

        deadline = time.monotonic() + DIE_TIMEOUT_SECONDS
        while httpx.get(f"{server.url}/livez").status_code != 503:
            assert time.monotonic() < deadline, "it still says that it is alive"
            time.sleep(0.05)
        assert httpx.get(f"{server.url}/healthz").status_code == 503


def test_one_failed_check_replaces_every_connection_that_postgres_has_closed(
    start_server: StartServer, create_users: CreateUsers, postgres_url: str
) -> None:
    """Each would otherwise fail whoever gets it next, and one check after another."""
    name = uuid4().hex
    server = start_server(WAYPOINT_DATABASE_URL=f"{postgres_url}?application_name={name}")
    [ada] = create_users(1)

    with psycopg.connect(postgres_url, autocommit=True) as postgres:
        assert _ask_on_every_connection(server, ada, postgres) == {200}
        # The timeout makes it wait until each has really ended.
        ended = postgres.execute(
            """
            SELECT pg_terminate_backend(pid, %s) FROM pg_stat_activity WHERE application_name = %s
            """,
            [DIE_TIMEOUT_SECONDS * 1000, name],
        ).fetchall()
        assert ended == [(True,)] * POSTGRES_CONNECTIONS

        checks = [httpx.get(f"{server.url}/healthz").status_code for _ in range(2)]

        assert checks == [503, 200]
        assert _ask_on_every_connection(server, ada, postgres) == {200}


def test_connects_again_soon_after_an_address_of_postgres_where_nobody_answers(
    start_server: StartServer, postgres_url: str
) -> None:
    """So it is for a while when Postgres moves to another machine."""
    has_moved = threading.Event()
    with _listen_in_between(postgres_url, answers=has_moved.is_set) as address:
        url = urlsplit(postgres_url)
        login = f"{url.username}:{url.password}"
        server = start_server(WAYPOINT_DATABASE_URL=f"postgresql://{login}@{address}{url.path}")
        assert httpx.get(f"{server.url}/healthz").status_code == 503

        has_moved.set()

        deadline = time.monotonic() + CONNECT_AGAIN_TIMEOUT_SECONDS
        while httpx.get(f"{server.url}/healthz").status_code != 200:
            assert time.monotonic() < deadline, "it still waits for the old address"


def _ask_on_every_connection(
    server: Server, user: SignedInUser, postgres: psycopg.Connection
) -> set[int]:
    """The statuses of many requests at once, which together use the whole pool of the server."""

    def ask(_: int) -> int:
        with server.client(user) as client:
            return client.get("/api/me").status_code

    with ThreadPoolExecutor(REQUESTS_AT_ONCE) as pool:
        with postgres.transaction():
            # Whoever has a connection keeps it, so the pool has to open all it may.
            postgres.execute("LOCK TABLE sessions")
            statuses = pool.map(ask, range(REQUESTS_AT_ONCE))
            wait_for_blocked_connection(postgres, POSTGRES_CONNECTIONS)
        return set(statuses)


@contextlib.contextmanager
def _redis_with_own_channel(redis_url: str) -> Iterator[str]:
    """An address of Redis whose servers do not share messages with those of other tests."""

    def rename(data: bytes) -> bytes:
        return data.replace(CHANNEL.encode(), OWN_CHANNEL.encode())

    with _listen_in_between(redis_url, change=rename) as address:
        yield f"redis://{address}"


@contextlib.contextmanager
def _listen_in_between(
    url: str,
    change: Callable[[bytes], bytes] = lambda data: data,
    answers: Callable[[], bool] = lambda: True,
) -> Iterator[str]:
    """An address that passes everything on to the service behind this URL, with this change.

    A connection that is opened while it does not answer never gets one.
    """
    service = urlsplit(url)

    def pass_on(source: socket.socket, target: socket.socket) -> None:
        with contextlib.suppress(OSError):
            while data := source.recv(65_536):
                target.sendall(change(data))
        with contextlib.suppress(OSError):
            target.shutdown(socket.SHUT_RDWR)

    class Handler(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            if not answers():
                while self.request.recv(65_536):
                    pass
                return
            with socket.create_connection((service.hostname, service.port)) as target:
                back = threading.Thread(target=pass_on, args=(target, self.request), daemon=True)
                back.start()
                pass_on(self.request, target)
                back.join()

    class Listener(socketserver.ThreadingTCPServer):
        # The server under test keeps its connections for longer than this.
        daemon_threads = True

    with Listener(("127.0.0.1", 0), Handler) as listener:
        threading.Thread(target=listener.serve_forever).start()
        try:
            yield f"127.0.0.1:{listener.server_address[1]}"
        finally:
            listener.shutdown()
