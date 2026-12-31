"""What the containers of the servers are doing, if they run in Docker on this machine."""

import subprocess
import time
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from waypoint_server.rooms import READS_TOO_SLOWLY

from .errors import LoadTestError


@dataclass(frozen=True)
class CpuReading:
    read_at: float
    used_seconds: float


class Containers:
    """Those of a Compose project, or none."""

    def __init__(self, project: str | None) -> None:
        self._names = [] if project is None else _names_of(project)
        self._project = project

    def read_cpu(self) -> dict[str, CpuReading]:
        with ThreadPoolExecutor(max_workers=max(1, len(self._names))) as pool:
            return dict(zip(self._names, pool.map(_read_cpu, self._names), strict=True))

    def cpus_since(self, before: Mapping[str, CpuReading]) -> dict[str, float]:
        """How many processors each container used on average, by a name without the project."""
        return {
            name.removeprefix(f"{self._project}-"): (now.used_seconds - before[name].used_seconds)
            / (now.read_at - before[name].read_at)
            for name, now in self.read_cpu().items()
        }

    def count_slow_readers(self) -> int:
        """How many connections the servers have closed because too much was waiting for them."""
        servers = [name for name in self._names if "-server-" in name]
        return sum(_run("docker", "logs", each).count(READS_TOO_SLOWLY) for each in servers)


def _names_of(project: str) -> list[str]:
    label = f"label=com.docker.compose.project={project}"
    return sorted(_run("docker", "ps", "--filter", label, "--format", "{{.Names}}").split())


def _read_cpu(name: str) -> CpuReading:
    used = _run("docker", "exec", name, "cat", "/sys/fs/cgroup/cpu.stat")
    read_at = time.monotonic()
    [microseconds] = [line.split()[1] for line in used.splitlines() if "usage_usec" in line]
    return CpuReading(read_at, int(microseconds) / 1_000_000)


def _run(*command: str) -> str:
    result = subprocess.run(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False
    )
    if result.returncode:
        raise LoadTestError(f"{' '.join(command)} failed: {result.stdout.strip()}")
    return result.stdout
