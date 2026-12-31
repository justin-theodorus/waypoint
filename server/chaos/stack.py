"""The stack that the chaos tests start for themselves, break and remove, with Compose."""

import asyncio
import os
import re
import signal
import subprocess
import time
from abc import ABC, abstractmethod
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

import httpx

ROOT = Path(__file__).parents[2]
START_TIMEOUT_SECONDS = 180
COMMAND_TIMEOUT_SECONDS = 60
STOP_SECONDS = "1"
TOXIPROXY_API_PORT = "8474"
MEMBERS_PORT = "8080"
READ_METRICS = (
    "import urllib.request as r; print(r.urlopen('http://127.0.0.1:9464').read().decode())"
)

type Service = Literal["postgres", "redis", "server"]
type Route = Literal["members", "postgres", "redis"]
"""A connection through Toxiproxy, by its name in deploy/toxiproxy/toxiproxy.json."""
type Direction = Literal["upstream", "downstream"]


class StackError(Exception):
    """A command that the chaos tests need did not work."""


class Stack(ABC):
    """What a chaos test needs of the servers and databases that it breaks."""

    def __init__(self, env: dict[str, str]) -> None:
        self._env = env

    @abstractmethod
    async def url(self) -> str:
        """Where members reach the servers."""

    @abstractmethod
    async def database_url(self) -> str:
        """Postgres itself. Ask again after a restart, because the address may be another one."""

    @abstractmethod
    async def containers(self, service: Service) -> list[str]:
        """What names each of the service's running containers here."""

    @abstractmethod
    async def server_log(self) -> str:
        """Everything that the servers have logged, also those that were killed."""

    @abstractmethod
    async def kill(self, container: str) -> None:
        """End it at once, as a crash does."""

    @abstractmethod
    async def start(self, service: Service, container: str) -> None:
        """After it was killed, wait until the service has all of its containers again."""

    @abstractmethod
    async def _execute(self, container: str, *command: str) -> str:
        """Run a command in the container and return what it printed."""

    async def count_connections(self, server: str) -> int:
        """How many members are connected to the server in this container."""
        metrics = await self._execute(server, "python", "-c", READ_METRICS)
        found = re.search(r"^waypoint_connections (\d+)", metrics, re.MULTILINE)
        if found is None:
            raise StackError(f"the server {server} does not report its connections")
        return int(found[1])

    async def seconds_to_answer(self) -> float:
        """How long a member waits for a server that asks Postgres and Redis something first."""
        url = await self.url()
        async with httpx.AsyncClient(trust_env=False, timeout=COMMAND_TIMEOUT_SECONDS) as client:
            started_at = time.monotonic()
            await client.get(f"{url}/healthz")
            return time.monotonic() - started_at

    async def _run(self, *command: str) -> str:
        process = await asyncio.create_subprocess_exec(
            *command,
            cwd=ROOT,
            env=self._env,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            async with asyncio.timeout(COMMAND_TIMEOUT_SECONDS):
                output, errors = await process.communicate()
        except TimeoutError as error:
            process.kill()
            raise StackError(f"{' '.join(command)} took too long") from error
        if process.returncode != 0:
            raise StackError(f"{' '.join(command)} failed: {errors.decode().strip()}")
        return output.decode()


class ComposeStack(Stack):
    """Use it with running_stack()."""

    async def compose(self, *args: str) -> str:
        return await self._run("docker", "compose", *args)

    async def url(self) -> str:
        """Where members reach the servers, through Toxiproxy."""
        return f"http://{await self._address('toxiproxy', MEMBERS_PORT)}"

    async def database_url(self) -> str:
        """Postgres itself. Ask again after a restart, because Docker then picks another port."""
        address = await self._address("postgres", "5432")
        return f"postgresql://waypoint:waypoint@{address}/waypoint"

    async def containers(self, service: Service) -> list[str]:
        """The IDs of the service's running containers."""
        return (await self.compose("ps", "--quiet", service)).split()

    async def server_log(self) -> str:
        return await self.compose("logs", "--no-color", "server")

    async def kill(self, container: str) -> None:
        """End it at once, as a crash does. Docker does not start it again by itself."""
        await self._run("docker", "kill", container)

    async def start(self, service: Service, container: str) -> None:
        await self._run("docker", "start", container)
        await self.compose("up", "--detach", "--wait", "--no-deps", "--no-recreate", service)

    async def _execute(self, container: str, *command: str) -> str:
        return await self._run("docker", "exec", container, *command)

    async def add_toxic(
        self, route: Route, toxic: str, direction: Direction, **attributes: int
    ) -> None:
        """Do this to every connection on the route, also to those that are open."""
        await self._call_toxiproxy(
            f"/proxies/{route}/toxics",
            {"type": toxic, "stream": direction, "attributes": attributes},
        )

    async def cut(self, route: Route) -> None:
        """Close every connection on the route. New ones get through again right away."""
        await self._call_toxiproxy(f"/proxies/{route}", {"enabled": False})
        await self._call_toxiproxy(f"/proxies/{route}", {"enabled": True})

    async def repair_network(self) -> None:
        """Undo everything that was done with Toxiproxy."""
        await self._call_toxiproxy("/reset", {})

    async def _call_toxiproxy(self, path: str, body: dict[str, object]) -> None:
        address = await self._address("toxiproxy", TOXIPROXY_API_PORT)
        async with httpx.AsyncClient(trust_env=False, timeout=COMMAND_TIMEOUT_SECONDS) as client:
            (await client.post(f"http://{address}{path}", json=body)).raise_for_status()

    async def _address(self, service: str, port: str) -> str:
        return (await self.compose("port", service, port)).strip()


@contextmanager
def running_stack(server_count: int, log: Path) -> Iterator[ComposeStack]:
    """Start the stack under a name of its own, and remove it again whatever happens.

    What its containers logged ends up in the log.
    """
    env = {
        **os.environ,
        "COMPOSE_PROJECT_NAME": f"waypoint-chaos-{os.getpid()}",
        "COMPOSE_FILE": f"compose.yaml{os.pathsep}deploy/chaos.compose.yaml",
        "COMPOSE_PROFILES": "servers",
        # Docker picks free ones.
        "WAYPOINT_PORT": "0",
        "WAYPOINT_POSTGRES_PORT": "0",
        "WAYPOINT_REDIS_PORT": "0",
        "WAYPOINT_SERVERS": str(server_count),
        "WAYPOINT_TRACE_RATIO": "0",
    }
    try:
        up = ("docker", "compose", "up", "--build", "--detach", "--wait")
        start_stack([*up, "--wait-timeout", str(START_TIMEOUT_SECONDS)], env)
        yield ComposeStack(env)
    finally:
        ignore_interrupts()
        try:
            log.write_text(_compose(env, "logs", "--no-color", "--timestamps").stdout)
        finally:
            _remove(env)


def ignore_interrupts() -> None:
    """While removing the stack, because a second Ctrl+C must not leave some of it behind."""
    for each in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(each, signal.SIG_IGN)


def start_stack(command: Sequence[str], env: dict[str, str], *, is_script: bool = False) -> None:
    with subprocess.Popen(
        command,
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        start_new_session=True,
    ) as starting:
        try:
            output, _ = starting.communicate()
        except KeyboardInterrupt:
            # Let it end by itself, so that it creates nothing more after the removal has begun.
            if is_script:
                # A shell passes nothing on to the command that it waits for.
                os.killpg(starting.pid, signal.SIGINT)
            else:
                starting.send_signal(signal.SIGINT)
            starting.communicate()
            raise
    if starting.returncode != 0:
        raise StackError(f"the stack did not start: {output}")


def _remove(env: dict[str, str]) -> None:
    removed = _compose(env, "down", "--volumes", "--rmi", "local", "--timeout", STOP_SECONDS)
    if removed.returncode != 0:
        raise StackError(f"could not remove {env['COMPOSE_PROJECT_NAME']}: {removed.stdout}")


def _compose(env: dict[str, str], *args: str) -> subprocess.CompletedProcess[str]:
    return run_uninterrupted(["docker", "compose", *args], env)


def run_uninterrupted(
    command: Sequence[str], env: dict[str, str]
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        check=False,
        # Ctrl+C goes to every process of the terminal, and would stop the removal too.
        start_new_session=True,
    )
