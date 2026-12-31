"""What a run was done on."""

import os
import platform
import subprocess
from pathlib import Path

GIBIBYTE = 1024**3


def describe_machine() -> dict[str, str]:
    memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    return {
        "Machine": f"{_processor()}, {os.cpu_count()} processors, {memory / GIBIBYTE:.0f} GiB",
        "System": f"{platform.system()} {platform.release()}, {platform.machine()}",
        "Python of the load generator": platform.python_version(),
        "Commit": _try("git", "describe", "--always", "--dirty"),
    }


def describe_docker() -> dict[str, str]:
    given = _try("docker", "info", "--format", "{{.ServerVersion}} {{.NCPU}} {{.MemTotal}}")
    if len(parts := given.split()) != 3:
        return {}
    version, processors, memory = parts
    size = f"{int(memory) / GIBIBYTE:.1f} GiB"
    return {"Docker": f"{version}, with {processors} processors and {size}"}


def load_average() -> str:
    """How many processes wanted a processor over the last minute."""
    return f"{os.getloadavg()[0]:.1f}"


def _processor() -> str:
    if name := _try("sysctl", "-n", "machdep.cpu.brand_string"):
        return name
    try:
        lines = Path("/proc/cpuinfo").read_text().splitlines()
    except OSError:
        lines = []
    names = [line.split(":", 1)[1].strip() for line in lines if line.startswith("model name")]
    return names[0] if names else "unknown processor"


def _try(*command: str) -> str:
    try:
        return subprocess.run(command, capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""
