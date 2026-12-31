import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Callable, Iterator

import httpx
import pytest

STARTUP_TIMEOUT_SECONDS = 20
SHUTDOWN_TIMEOUT_SECONDS = 10

type StartServer = Callable[..., str]


def pytest_configure() -> None:
    # Without this, a killed test run would leave the servers it started running.
    signal.signal(signal.SIGTERM, lambda *_: pytest.exit("terminated", returncode=143))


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


@pytest.fixture
def start_server(postgres_url: str, redis_url: str) -> Iterator[StartServer]:
    """Start the real server in its own process and return its base URL."""
    processes: list[subprocess.Popen[bytes]] = []

    def start(**env: str) -> str:
        # The server inherits a bound socket, so no other process can take its port.
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port: int = listener.getsockname()[1]
            process = subprocess.Popen(
                [
                    *(sys.executable, "-m", "uvicorn", "--factory"),
                    *("waypoint_server.app:create_app", "--fd", str(listener.fileno())),
                ],
                env={
                    **os.environ,
                    "WAYPOINT_DATABASE_URL": postgres_url,
                    "WAYPOINT_REDIS_URL": redis_url,
                    **env,
                },
                pass_fds=[listener.fileno()],
            )
        processes.append(process)
        _wait_until_listening(process, port)
        return f"http://127.0.0.1:{port}"

    yield start

    for process in processes:
        process.terminate()
        process.wait(timeout=SHUTDOWN_TIMEOUT_SECONDS)


def _wait_until_listening(process: subprocess.Popen[bytes], port: int) -> None:
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if process.poll() is not None:
            pytest.fail(f"the server exited with status {process.returncode}")
        try:
            httpx.get(f"http://127.0.0.1:{port}/", timeout=1)
        except httpx.TransportError:
            time.sleep(0.05)
        else:
            return
    pytest.fail(f"the server did not start within {STARTUP_TIMEOUT_SECONDS} seconds")
