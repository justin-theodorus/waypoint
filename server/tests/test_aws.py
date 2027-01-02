"""What runs on AWS, as far as it can be tested without AWS."""

import json
import os
import random
import re
import subprocess
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest

ROOT = Path(__file__).parents[2]
RESTART_TIMEOUT_SECONDS = 60
VISITOR = "203.0.113.9"
MADE_UP = "198.51.100.7"

type Services = dict[str, dict[str, Any]]

# The official image instead of the one with the board, which takes long to build, and ports that
# are free and lead only to this machine.
FOR_THIS_MACHINE = """
services:
  postgres:
    ports: !override ['127.0.0.1:0:5432']
  proxy:
    image: caddy:2.11-alpine
    build: !reset null
    ports: !override ['127.0.0.1:0:80']
"""


@dataclass(frozen=True)
class Stack:
    command: list[str]
    env: dict[str, str]

    def compose(self, *args: str, check: bool = True) -> str:
        return _run([*self.command, *args], self.env, check)

    def url(self) -> str:
        return f"http://{self.compose('port', 'proxy', '80').strip()}"

    def servers(self) -> list[str]:
        return self.compose("ps", "--quiet", "server").split()

    def visitor_through_cloudfront(self, forwarded_for: str) -> str:
        path = f"/api/me?{uuid4().hex}"
        header = f"X-Forwarded-For: {forwarded_for}"
        self.compose(
            *("exec", "--no-TTY", "redis", "wget", "-q", "-O", "-", "--header", header),
            f"http://proxy{path}",
            check=False,
        )
        return self.visitor_of(path)

    def visitor_of(self, path: str) -> str:
        """Who a server took this request to be from."""
        found = re.search(rf'(\S+):\d+ - "GET {re.escape(path)} ', self.compose("logs", "server"))
        assert found, "no server got the request"
        return found[1]


@pytest.fixture(scope="module")
def config() -> Services:
    """Everything that would run on AWS, the way it would run there."""
    command = _compose_command(ROOT / "deploy/aws/compose.yaml")
    env = {
        **os.environ,
        "WAYPOINT_POSTGRES_PASSWORD": "secret",
        "WAYPOINT_TRUSTED_PROXIES": "192.0.2.0/24",
    }
    services = json.loads(_run([*command, "config", "--format", "json"], env))["services"]
    assert isinstance(services, dict)
    return services


@pytest.fixture(scope="module")
def stack(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Stack]:
    override = tmp_path_factory.mktemp("aws") / "compose.yaml"
    override.write_text(FOR_THIS_MACHINE)
    # Another worktree may run this at the same time.
    network = f"10.{random.randrange(64, 255)}.{random.randrange(256)}"
    stack = Stack(
        _compose_command(ROOT / "deploy/aws/compose.yaml", override),
        {
            **os.environ,
            "COMPOSE_PROJECT_NAME": f"waypoint-aws-{os.getpid()}",
            "WAYPOINT_POSTGRES_PASSWORD": uuid4().hex,
            "WAYPOINT_NETWORK": network,
            # The other containers stand in for CloudFront. This machine connects from elsewhere.
            "WAYPOINT_TRUSTED_PROXIES": f"{network}.128/25",
        },
    )
    try:
        stack.compose("build", "server", "migrate")
        stack.compose("up", "--detach", "--wait", "--wait-timeout", "120", "proxy")
        yield stack
    finally:
        print(stack.compose("logs", "--no-color", "server", "proxy", check=False))
        stack.compose("down", "--volumes", "--rmi", "local", "--timeout", "1", check=False)


def test_only_the_proxy_and_postgres_listen_beyond_the_machine(
    config: Services,
) -> None:
    """The security group lets CloudFront reach the one and the load generator both."""
    published = {
        (name, port["target"])
        for name, service in config.items()
        for port in service.get("ports") or []
        if port.get("host_ip") != "127.0.0.1"
    }

    assert published == {("proxy", 80), ("postgres", 5432)}


def test_the_servers_do_not_run_as_local_ones(
    config: Services,
) -> None:
    """Otherwise they would write sign-in codes to the log, and use the password in this repo."""
    for name in ("server", "migrate"):
        environment = config[name]["environment"]
        assert "WAYPOINT_LOCAL" not in environment
        assert environment["WAYPOINT_DATABASE_URL"] == (
            "postgresql://waypoint:secret@postgres:5432/waypoint"
        )


@pytest.mark.containers
def test_a_visitor_cannot_make_up_an_address(stack: Stack) -> None:
    assert stack.visitor_through_cloudfront(f"{MADE_UP}, {VISITOR}") == VISITOR


@pytest.mark.containers
def test_a_visitor_who_is_a_cloudfront_of_their_own_is_not_believed_either(stack: Stack) -> None:
    """Anyone can put one in front of our address, and have it send what they like."""
    theirs = f"{stack.env['WAYPOINT_NETWORK']}.200"

    assert stack.visitor_through_cloudfront(f"{MADE_UP}, {theirs}") == theirs


@pytest.mark.containers
def test_whoever_does_not_come_through_cloudfront_is_not_believed(stack: Stack) -> None:
    path = f"/api/me?{uuid4().hex}"

    httpx.get(f"{stack.url()}{path}", headers={"X-Forwarded-For": VISITOR})

    assert stack.visitor_of(path) != VISITOR


@pytest.mark.containers
def test_a_server_that_hangs_is_started_again_and_the_other_one_goes_on(stack: Stack) -> None:
    hanging, _ = stack.servers()
    # Process 1 only starts the server and ends with it.
    _run(["docker", "exec", hanging, "python", "-c", "import os; os.kill(-1, 19)"], check=False)

    deadline = time.monotonic() + RESTART_TIMEOUT_SECONDS
    while _run(["docker", "inspect", "--format", "{{.RestartCount}}", hanging]).strip() == "0":
        assert time.monotonic() < deadline, "the server was not started again"
        time.sleep(0.5)

    for _ in range(4):
        assert httpx.get(f"{stack.url()}/healthz", timeout=10).status_code == 200


def _compose_command(*overrides: Path) -> list[str]:
    files = [ROOT / "compose.yaml", *overrides]
    return [
        *("docker", "compose", "--project-directory", str(ROOT)),
        *(part for file in files for part in ("--file", str(file))),
        *("--profile", "servers", "--profile", "monitoring"),
    ]


def _run(command: list[str], env: dict[str, str] | None = None, check: bool = True) -> str:
    result = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
    if check:
        assert result.returncode == 0, result.stderr
    return result.stdout + result.stderr
