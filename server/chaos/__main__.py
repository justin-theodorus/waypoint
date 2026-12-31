"""Start a stack, break it while simulated members edit, and check that nothing acknowledged was
lost and that every replica agrees.

Usage: uv run python -m server.chaos [scenario ...] [--kubernetes] [--rounds N] ...
"""

import argparse
import asyncio
import logging
import signal
import subprocess
import sys
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from random import Random

import httpx
import psycopg

from .cluster import running_cluster
from .faults import CLUSTER_SCENARIOS, SCENARIOS, Scenario
from .report import Report, ScenarioResult, Settings, render, write_report
from .run import ScenarioRun
from .stack import ROOT, Stack, StackError, running_stack

KUBERNETES = "Kubernetes, which replaces killed pods by itself"
MAX_SEED = 2**32
# The proxy picks servers at random, and each needs a member.
MIN_MEMBERS_PER_SERVER = 2


def main() -> int:
    arguments = _read_arguments()
    settings = Settings(
        stack=KUBERNETES if arguments.kubernetes else "Docker Compose",
        servers=arguments.servers,
        members=arguments.members,
        changes_per_second=arguments.changes_per_second,
        rounds=arguments.rounds,
        fault_seconds=arguments.fault_seconds,
        seed=arguments.seed,
    )
    started_at = datetime.now(UTC)
    arguments.report_dir.mkdir(parents=True, exist_ok=True)
    path: Path = arguments.report_dir / f"{started_at:%Y%m%d-%H%M%S}.md"
    # Ctrl+C removes the stack, so the other ways to stop this do the same. Python does not
    # listen to it by itself when a script starts this in the background.
    signal.signal(signal.SIGINT, signal.default_int_handler)
    for each in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(each, lambda *_: signal.raise_signal(signal.SIGINT))

    results: list[ScenarioResult] = []
    stopped_by: str | None = None
    try:
        log = path.with_suffix(".log")
        if arguments.kubernetes:
            with running_cluster(settings.servers, log) as cluster:
                chosen = _choose(CLUSTER_SCENARIOS, arguments.scenarios)
                asyncio.run(_run(cluster, chosen, settings, results))
        else:
            with running_stack(settings.servers, log) as stack:
                asyncio.run(_run(stack, _choose(SCENARIOS, arguments.scenarios), settings, results))
    except KeyboardInterrupt:
        stopped_by = "it was interrupted"
    except (StackError, OSError, httpx.HTTPError, psycopg.Error) as error:
        logging.exception("The run could not go on")
        stopped_by = repr(error)
    report = Report(
        started_at=f"{started_at:%Y-%m-%d %H:%M:%S} UTC",
        commit=_commit(),
        settings=settings,
        scenarios=results,
        stopped_by=stopped_by,
    )
    write_report(report, path)
    print(f"\n{render(report)}\nWritten to {path}, with .json and .log next to it")
    return 0 if report.passed else 1


def _choose[S: Stack](
    scenarios: Mapping[str, Scenario[S]], names: Sequence[str]
) -> list[Scenario[S]]:
    return [scenarios[name] for name in dict.fromkeys(names)]


async def _run[S: Stack](
    stack: S,
    scenarios: Sequence[Scenario[S]],
    settings: Settings,
    results: list[ScenarioResult],
) -> None:
    """Add each result when it is there, so that a run that ends early still reports them."""
    for round_number in range(1, settings.rounds + 1):
        for scenario in scenarios:
            print(f"{scenario.name}, round {round_number}", flush=True)
            run = ScenarioRun(stack, scenario, round_number, settings)
            try:
                await run.play()
            finally:
                results.append(run.result())
            print(f"  {'passed' if results[-1].passed else 'FAILED'}", flush=True)


def _read_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m server.chaos",
        description="Break a stack of its own while simulated members edit a trip, and check that "
        "nothing acknowledged was lost and that every replica agrees.",
    )
    parser.add_argument(
        "scenarios",
        nargs="*",
        metavar="scenario",
        help=f"any of {', '.join(SCENARIOS)}, or with --kubernetes any of "
        f"{', '.join(CLUSTER_SCENARIOS)}. All of them by default",
    )
    parser.add_argument(
        "--kubernetes",
        action="store_true",
        help="kill pods in a kind cluster instead of containers of Docker Compose",
    )
    parser.add_argument("--rounds", type=_positive_integer, default=3, help="3 by default")
    parser.add_argument(
        "--fault-seconds", type=_positive_number, default=10, help="how long each lasts, 10 seconds"
    )
    parser.add_argument("--servers", type=_positive_integer, default=2, help="2 by default")
    parser.add_argument("--members", type=_positive_integer, default=8, help="8 by default")
    parser.add_argument(
        "--changes-per-second",
        type=_positive_number,
        default=2,
        help="of each member, 2 by default",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=Random().randrange(MAX_SEED),
        help="repeats the same random choices, though not the same timing",
    )
    parser.add_argument("--report-dir", type=Path, default=ROOT / "reports/chaos")
    arguments = parser.parse_args()
    scenarios = list(CLUSTER_SCENARIOS if arguments.kubernetes else SCENARIOS)
    if unknown := [each for each in arguments.scenarios if each not in scenarios]:
        parser.error(f"unknown scenario {unknown[0]}. Choose from {', '.join(scenarios)}")
    arguments.scenarios = arguments.scenarios or scenarios
    if arguments.members < MIN_MEMBERS_PER_SERVER * arguments.servers:
        parser.error(f"there must be at least {MIN_MEMBERS_PER_SERVER} members for each server")
    return arguments


def _positive_integer(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return value


def _positive_number(text: str) -> float:
    value = float(text)
    if not 0 < value < float("inf"):
        raise argparse.ArgumentTypeError("must be above 0")
    return value


def _commit() -> str:
    result = subprocess.run(
        ["git", "describe", "--always", "--dirty"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    return result.stdout.strip() or "unknown"


if __name__ == "__main__":
    sys.exit(main())
