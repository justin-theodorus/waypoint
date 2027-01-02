import contextlib
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import count
from pathlib import Path
from types import FrameType
from typing import IO
from uuid import uuid4

import httpx
import pytest
from redis import Redis
from waypoint_server.server_link import CHANNEL, LATEST_CHANNEL

STARTUP_TIMEOUT_SECONDS = 20
SHUTDOWN_TIMEOUT_SECONDS = 10
LOG_TIMEOUT_SECONDS = 5
LINK_TIMEOUT_SECONDS = 5
LINK_CHANNELS = (CHANNEL, LATEST_CHANNEL)
STOP_SIGNALS = (signal.SIGINT, signal.SIGTERM)

_client_numbers = count(1)


@dataclass(frozen=True)
class SignedInUser:
    id: str
    email: str
    session: str


@dataclass(frozen=True)
class Address:
    """Where one or more servers answer."""

    url: str

    def client(self, user: SignedInUser | None = None) -> httpx.Client:
        """A new browser, at an address of its own so that tests do not share rate limits.

        Threads that ask at once each need their own. Otherwise one can close the connection that
        another has just been given, whose request then gets no answer:
        https://github.com/encode/httpcore/discussions/1132
        """
        number = next(_client_numbers)
        address = f"10.0.{number // 256}.{number % 256}"
        cookies = {"waypoint_session": user.session} if user else {}
        headers = {"X-Forwarded-For": address}
        return httpx.Client(base_url=self.url, headers=headers, cookies=cookies)


@dataclass(frozen=True)
class Server(Address):
    log: Path
    process: subprocess.Popen[bytes]

    def kill(self) -> None:
        """End the server at once, as a crash does."""
        self.process.kill()
        self.process.wait()

    def stop(self) -> None:
        """Ask the server to stop, as Kubernetes and Docker do, and wait until it has."""
        self.process.terminate()
        self.process.wait(timeout=SHUTDOWN_TIMEOUT_SECONDS)

    def logged_code(self, email: str) -> str:
        """The newest sign-in code in the log for this email."""
        return self.wait_for_log(rf"Sign-in code for {re.escape(email)}: (\d+)")

    def wait_for_log(self, pattern: str) -> str:
        """The newest match in the log, or its group if the pattern has one."""
        deadline = time.monotonic() + LOG_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            if matches := re.findall(pattern, self.log.read_text()):
                return str(matches[-1])
            time.sleep(0.05)
        pytest.fail(f"nothing in the log matches {pattern}")


type StartServer = Callable[..., Server]
type CreateUsers = Callable[..., list[SignedInUser]]
type AddMember = Callable[..., None]


def pytest_configure() -> None:
    # Without this, a killed test run would leave the servers it started running.
    for each in STOP_SIGNALS:
        signal.signal(each, _stop)


def _stop(number: int, _frame: FrameType | None) -> None:
    # Ctrl+C in scripts/check.sh sends both, and the second would interrupt the cleanup.
    for each in STOP_SIGNALS:
        signal.signal(each, signal.SIG_IGN)
    pytest.exit(signal.Signals(number).name, returncode=128 + number)


def _service_url(name: str) -> str:
    url = os.environ.get(name)
    if not url:
        pytest.fail(
            f"{name} is not set. Run the tests with: scripts/with-services.sh uv run pytest"
        )
    return url


@pytest.fixture(scope="session")
def postgres_url() -> str:
    return _service_url("WAYPOINT_DATABASE_URL")


@pytest.fixture(scope="session")
def redis_url() -> str:
    return _service_url("WAYPOINT_REDIS_URL")


@pytest.fixture(scope="session")
def server_env(postgres_url: str, redis_url: str) -> dict[str, str]:
    return {
        **os.environ,
        "WAYPOINT_DATABASE_URL": postgres_url,
        "WAYPOINT_REDIS_URL": redis_url,
        "WAYPOINT_LOCAL": "1",
        # Longer than any test, so that only the tests of the comparison see its messages.
        "WAYPOINT_COMPARE_INTERVAL_SECONDS": "3600",
    }


@pytest.fixture(scope="session")
def migrated(server_env: dict[str, str]) -> None:
    run_command(server_env, "migrate")


@pytest.fixture
def start_server(
    server_env: dict[str, str], migrated: None, tmp_path: Path
) -> Iterator[StartServer]:
    """Start the real server in its own process, with extra environment variables."""
    with contextlib.ExitStack() as running:

        def start(**env: str) -> Server:
            log = tmp_path / f"server-{time.monotonic_ns()}.log"
            return running.enter_context(_run_server({**server_env, **env}, log))

        yield start


@pytest.fixture(scope="session")
def server(
    server_env: dict[str, str], migrated: None, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[Server]:
    """One server with default settings, shared by the whole run."""
    with _run_server(server_env, tmp_path_factory.mktemp("server") / "server.log") as running:
        yield running


@pytest.fixture
def create_users(server_env: dict[str, str], migrated: None) -> CreateUsers:
    """Create this many users with a session each, without using up sign-in codes."""
    return lambda count: create_signed_in_users(server_env, count)


@pytest.fixture
def add_member(server_env: dict[str, str]) -> AddMember:
    """Add someone to a trip without an invite link."""

    def add(trip_id: str, user: SignedInUser, role: str = "editor") -> None:
        run_command(server_env, "add-member", trip_id, user.email, "--role", role)

    return add


def create_signed_in_users(env: dict[str, str], count: int) -> list[SignedInUser]:
    emails = [f"{uuid4().hex}@example.com" for _ in range(count)]
    printed = run_command(env, "create-user", *emails)
    return [SignedInUser(**json.loads(line)) for line in printed.splitlines()]


def run_command(env: dict[str, str], *args: str) -> str:
    """Run the waypoint-server command line and return what it printed."""
    result = subprocess.run(
        [sys.executable, "-m", "waypoint_server", *args],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return result.stdout


def start_linked(start_server: StartServer, **env: str) -> Server:
    """Start a server and wait until messages from other servers reach it, on every channel.

    The log only tells of the first channel, so this counts its subscriptions in Redis, which
    finds them by a client name of their own.
    """
    name = uuid4().hex
    redis_url = env.get("WAYPOINT_REDIS_URL") or _service_url("WAYPOINT_REDIS_URL")
    server = start_server(**{**env, "WAYPOINT_REDIS_URL": f"{redis_url}?client_name={name}"})
    deadline = time.monotonic() + LINK_TIMEOUT_SECONDS
    with Redis.from_url(redis_url) as redis:
        while (count := _count_subscriptions(redis, name)) != len(LINK_CHANNELS):
            assert time.monotonic() < deadline, f"it listens to {count} of {LINK_CHANNELS}"
            time.sleep(0.05)
    return server


def _count_subscriptions(redis: Redis, client_name: str) -> int:
    clients = redis.client_list(_type="pubsub")
    return sum(int(client["sub"]) for client in clients if client["name"] == client_name)


def sign_in(server: Server, email: str) -> httpx.Client:
    """A browser signed in the way a person does it, with the code from the log."""
    client = server.client()
    challenge = client.post("/api/sign-in/codes", json={"email": email}).json()["challenge"]
    response = client.post(
        "/api/sign-in", json={"challenge": challenge, "code": server.logged_code(email)}
    )
    assert response.status_code == 200, response.text
    return client


@contextlib.contextmanager
def _run_server(env: dict[str, str], log: Path) -> Iterator[Server]:
    with log.open("wb") as output:
        process, port = _spawn(env, output)
        try:
            _wait_until_listening(process, port, log)
            yield Server(url=f"http://127.0.0.1:{port}", log=log, process=process)
        finally:
            process.terminate()
            process.wait(timeout=SHUTDOWN_TIMEOUT_SECONDS)
            # pytest shows this when the test fails.
            print(log.read_text())


def _spawn(env: dict[str, str], output: IO[bytes]) -> tuple[subprocess.Popen[bytes], int]:
    # The server inherits a bound socket, so no other process can take its port.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port: int = listener.getsockname()[1]
        process = subprocess.Popen(
            [
                *(sys.executable, "-m", "waypoint_server"),
                *("serve", "--fd", str(listener.fileno())),
            ],
            env=env,
            pass_fds=[listener.fileno()],
            stdout=output,
            stderr=subprocess.STDOUT,
        )
    return process, port


def _wait_until_listening(process: subprocess.Popen[bytes], port: int, log: Path) -> None:
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if process.poll() is not None:
            pytest.fail(f"the server exited with status {process.returncode}\n{log.read_text()}")
        try:
            httpx.get(f"http://127.0.0.1:{port}/", timeout=1)
        except httpx.TransportError:
            time.sleep(0.05)
        else:
            return
    pytest.fail(f"the server did not start within {STARTUP_TIMEOUT_SECONDS} seconds")
