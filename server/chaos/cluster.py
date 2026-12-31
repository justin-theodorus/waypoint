"""The stack in a kind cluster that the chaos tests start for themselves, break and remove."""

import asyncio
import json
import os
import re
import subprocess
import time
from base64 import b64decode
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .stack import (
    ROOT,
    Service,
    Stack,
    StackError,
    ignore_interrupts,
    run_uninterrupted,
    start_stack,
)

SCRIPT = str(ROOT / "deploy/kind/stack.sh")
PROXY_PORT = "30080/tcp"
REPLACE_TIMEOUT_SECONDS = 120
POLL_SECONDS = 0.5
# Uvicorn's last words, which a server that was killed does not get to say.
FINISHED = "Finished server process"

# Ends every process of a container, and waits until it has.
KILL_CONTAINER = """
pid=$(crictl inspect --output go-template --template '{{.info.pid}}' "$1")
# Zero would be every process of this script.
[ "$pid" -gt 0 ]
kill -KILL "$pid"
while [ -e "/proc/$pid" ]; do sleep 0.01; done
"""
# Kubernetes deletes the logs of a pod with the pod. A second name for each file keeps it, also for
# what is still to come. The number of the file is part of that name, because a long log goes on in
# a new file.
KEEP_LOGS = """
mkdir -p /var/log/waypoint
cd /var/log/pods
for log in waypoint_*/*/*.log; do
  ln -f "$log" "/var/log/waypoint/${log//\\//_}.$(stat --format %i "$log")"
done
cd /var/log/waypoint
"""


class ClusterStack(Stack):
    """Use it with running_cluster(). Its containers are pods, each with one container."""

    def __init__(self, env: dict[str, str], server_count: int) -> None:
        super().__init__(env)
        self._node = _node(env)
        self._pod_counts: Mapping[Service, int] = {
            "postgres": 1,
            "redis": 1,
            "server": server_count,
        }
        self._to_postgres: subprocess.Popen[str] | None = None
        self._database_url = ""

    async def url(self) -> str:
        return f"http://{(await self._run('docker', 'port', self._node, PROXY_PORT)).strip()}"

    async def database_url(self) -> str:
        if self._to_postgres is None:
            self._to_postgres = self._forward_to_postgres()
            assert self._to_postgres.stdout is not None
            answer = await asyncio.to_thread(self._to_postgres.stdout.readline)
            address = re.match(r"Forwarding from (\S+)", answer)
            if address is None:
                self.close()
                raise StackError(f"Postgres cannot be reached from here: {answer.strip()}")
            secret = await self._kubectl("get", "secret", "postgres", "--output", "json")
            password = b64decode(json.loads(secret)["data"]["password"]).decode()
            self._database_url = f"postgresql://waypoint:{password}@{address[1]}/waypoint"
        return self._database_url

    async def containers(self, service: Service) -> list[str]:
        """The names of the service's pods that are ready and not on their way out."""
        return [
            pod["metadata"]["name"]
            for pod in await self._pods(service)
            if "deletionTimestamp" not in pod["metadata"]
            and any(
                each["type"] == "Ready" and each["status"] == "True"
                for each in pod["status"].get("conditions", [])
            )
        ]

    async def server_log(self) -> str:
        return await self._in_node(f"{KEEP_LOGS} cat waypoint_server-*")

    async def kill(self, container: str) -> None:
        """End its processes, and then have Kubernetes replace the pod.

        Deleting it would first ask the processes to stop. Without deleting it, the same pod would
        start again, at the same address.
        """
        await self._in_node(KEEP_LOGS)
        pod = json.loads(await self._kubectl("get", "pod", container, "--output", "json"))
        [status] = pod["status"]["containerStatuses"]
        await self._in_node(KILL_CONTAINER, status["containerID"].removeprefix("containerd://"))
        await self._kubectl("delete", "pod", container, "--grace-period=1")
        # The way to Postgres ends with its pod.
        self.close()

    async def start(self, service: Service, container: str) -> None:
        deadline = time.monotonic() + REPLACE_TIMEOUT_SECONDS
        while len(await self.containers(service)) != self._pod_counts[service]:
            if time.monotonic() > deadline:
                raise StackError(f"Kubernetes did not replace the pod {container}")
            await asyncio.sleep(POLL_SECONDS)

    async def restart_servers(self) -> None:
        """Replace every server as an update does, and make sure that none had to be killed."""
        await self._in_node(KEEP_LOGS)
        old = await self.containers("server")
        await self._kubectl("rollout", "restart", "deployment/server")
        await self._kubectl("rollout", "status", "deployment/server")
        await self._kubectl(
            "wait", "--for=delete", "--timeout=50s", *(f"pod/{name}" for name in old)
        )
        for name in old:
            if FINISHED not in await self._in_node(f"{KEEP_LOGS} cat waypoint_{name}_*"):
                raise StackError(f"the server {name} did not stop by itself in time")

    def close(self) -> None:
        """Let go of Postgres."""
        if self._to_postgres:
            self._to_postgres.kill()
            self._to_postgres.communicate()
            self._to_postgres = None

    def _forward_to_postgres(self) -> subprocess.Popen[str]:
        return subprocess.Popen(
            [SCRIPT, "kubectl", "port-forward", "service/postgres", ":5432"],
            cwd=ROOT,
            env=self._env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            # Ctrl+C is for the test, which ends this itself.
            start_new_session=True,
        )

    async def _pods(self, service: Service) -> list[dict[str, Any]]:
        found = await self._kubectl("get", "pods", f"--selector=app={service}", "--output=json")
        pods: list[dict[str, Any]] = json.loads(found)["items"]
        return pods

    async def _execute(self, container: str, *command: str) -> str:
        return await self._kubectl("exec", container, "--", *command)

    async def _kubectl(self, *args: str) -> str:
        return await self._run(SCRIPT, "kubectl", *args)

    async def _in_node(self, script: str, *args: str) -> str:
        return await self._run(*_in_node(self._node, script, *args))


@contextmanager
def running_cluster(server_count: int, log: Path) -> Iterator[ClusterStack]:
    """Start the stack in a cluster of its own, and remove it again whatever happens.

    What its pods logged ends up in the log.
    """
    env = {
        **os.environ,
        "WAYPOINT_KIND_CLUSTER": f"waypoint-chaos-{os.getpid()}",
        # A free one.
        "WAYPOINT_PORT": "0",
        "WAYPOINT_SERVERS": str(server_count),
    }
    cluster = ClusterStack(env, server_count)
    try:
        print("Starting a cluster, which takes a minute or two", flush=True)
        start_stack([SCRIPT, "up"], env, is_script=True)
        yield cluster
    finally:
        ignore_interrupts()
        try:
            cluster.close()
            log.write_text(_read_everything(env))
        finally:
            removed = run_uninterrupted([SCRIPT, "down"], env)
            if removed.returncode != 0:
                raise StackError(
                    f"could not remove {env['WAYPOINT_KIND_CLUSTER']}: {removed.stdout}"
                )


def _read_everything(env: dict[str, str]) -> str:
    """What there is to know, also if only some of it is there."""
    commands = (
        [SCRIPT, "kubectl", "get", "pods", "--output=wide"],
        [SCRIPT, "kubectl", "get", "events", "--sort-by=.lastTimestamp"],
        _in_node(_node(env), f"{KEEP_LOGS} tail --lines=+1 -- *"),
    )
    return "\n".join(run_uninterrupted(command, env).stdout for command in commands)


def _node(env: Mapping[str, str]) -> str:
    """The container that is the cluster's only node."""
    return f"{env['WAYPOINT_KIND_CLUSTER']}-control-plane"


def _in_node(node: str, script: str, *args: str) -> list[str]:
    return ["docker", "exec", node, "bash", "-euc", script, "bash", *args]
