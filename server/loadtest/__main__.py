"""Measure running servers. scripts/load-test.sh starts some, runs this and removes them.

WAYPOINT_DATABASE_URL must be their database. Users and trips made for the test stay there.
"""

import argparse
import json
import math
import os
import resource
import shlex
import signal
import sys
from collections.abc import Callable
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path

from .containers import Containers
from .load import Load
from .machine import describe_docker, describe_machine, load_average
from .report import Findings, Search, write_report
from .results import Result, Verdict
from .run import LoadTestError, Runner
from .search import find_limit
from .storage import measure_storage
from .trips import Trips

PARTS = ("headline", "editors", "trips", "storage")
# Enough to see that every part works, in about a minute. Too little for numbers to rely on.
SHORT = {
    "seconds": 10.0,
    "step_seconds": 5.0,
    "warm_up_seconds": 2.0,
    "max_editors": 40,
    "first_trips": 5,
    "max_trips": 10,
    "storage": [500, 1000],
}
OPEN_FILES = 16_384
# A new trip has some operations already.
SMALLEST_HISTORY = 100


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="load-test",
        description=__doc__,
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--url", required=True, help="the one address of all servers")
    parser.add_argument("--project", help="Compose project to read the used processors of")
    parser.add_argument(
        *("--setting", "-s"),
        type=_setting,
        action="append",
        default=[],
        metavar="NAME=VALUE",
        help="something to say in the report about the servers",
    )
    parser.add_argument("--short", action="store_true", help="only see whether everything works")
    parser.add_argument("--only", choices=PARTS, action="append", help="leave the others out")
    parser.add_argument("--editors", type=_count, default=20, help="on one trip, for the headline")
    parser.add_argument("--rate", type=_amount, default=1.0, help="operations/s of each editor")
    parser.add_argument("--seconds", type=_amount, default=120.0, help="to measure the headline")
    parser.add_argument("--step-seconds", type=_amount, default=20.0, help="for each other load")
    parser.add_argument("--warm-up-seconds", type=_amount, default=5.0, help="not measured")
    parser.add_argument("--max-editors", type=_count, default=640, help="on one trip")
    parser.add_argument("--editors-per-trip", type=_count, default=5, help="when adding trips")
    parser.add_argument("--first-trips", type=_count, default=10, help="when adding trips")
    parser.add_argument("--max-trips", type=_count, default=640)
    parser.add_argument(
        *("--storage", "-n"),
        type=_operations,
        nargs="+",
        default=[500, 1000, 2000, 5000, 10_000],
        help="operations a trip has when it is measured",
    )
    parser.add_argument(
        "--processes",
        type=_count,
        default=max(1, (os.cpu_count() or 1) // 3),
        help="of the load generator",
    )
    parser.add_argument("--json", type=Path, help="also write every number to this file")
    if "--short" in sys.argv:
        parser.set_defaults(**SHORT)
    arguments = parser.parse_args()
    if min(arguments.editors, arguments.editors_per_trip) < 2:
        parser.error("a trip needs at least two editors, so that operations have someone to reach")
    database_url = os.environ.get("WAYPOINT_DATABASE_URL")
    if not database_url:
        parser.error("WAYPOINT_DATABASE_URL is not set")

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    _allow_open_files()
    try:
        findings = _measure(arguments, database_url)
    except LoadTestError as error:
        sys.exit(f"load test failed: {error}")
    print(write_report(findings))
    if arguments.json:
        arguments.json.write_text(json.dumps(_without_infinity(asdict(findings)), indent=2))
    if findings.headline and findings.headline.missing:
        sys.exit("load test failed: some operations of the headline run did not reach everyone")


def _measure(arguments: argparse.Namespace, database_url: str) -> Findings:
    parts = arguments.only or PARTS
    trips = Trips(arguments.url, database_url)
    containers = Containers(arguments.project)
    runner = Runner(arguments.url, trips, containers, arguments.processes)
    load_before = load_average()
    started_at = datetime.now(UTC)

    def run(trip_count: int, editors: int, seconds: float) -> Result:
        load = Load(trip_count, editors, arguments.rate, seconds, arguments.warm_up_seconds)
        _say(f"{trip_count} trips with {editors} editors for {seconds:g} seconds")
        result = runner.run(load)
        _say(f"  p99 {result.everyone.p99 * 1000:.0f} ms, {result.verdict}")
        return result

    headline = None
    if "headline" in parts:
        headline = run(1, arguments.editors, arguments.seconds)
    searches = []
    if "editors" in parts:
        searches.append(
            _search(
                "editors on one trip",
                f"Each editor makes {arguments.rate:g} operations per second for "
                f"{arguments.step_seconds:g} seconds, and everyone gets the operations of everyone "
                "else.",
                (arguments.editors, arguments.max_editors, 2),
                lambda size: run(1, size, arguments.step_seconds),
            )
        )
    if "trips" in parts:
        searches.append(
            _search(
                "trips",
                f"Each trip has {arguments.editors_per_trip} editors of its own, and each of them "
                f"makes {arguments.rate:g} operations per second for {arguments.step_seconds:g} "
                "seconds.",
                (arguments.first_trips, arguments.max_trips, 1),
                lambda size: run(size, arguments.editors_per_trip, arguments.step_seconds),
            )
        )
    storage = []
    if "storage" in parts:
        _say(f"a trip with up to {max(arguments.storage)} operations")
        storage = measure_storage(trips, database_url, arguments.storage)
    settings = {
        "Started": f"{started_at:%Y-%m-%d %H:%M} UTC",
        **describe_machine(),
        **(describe_docker() if arguments.project else {}),
        "Load average before and after": f"{load_before} and {load_average()}",
        "Processes of the load generator": str(arguments.processes),
        "Warm-up": f"{arguments.warm_up_seconds:g} seconds before each run, not measured",
        "Command": shlex.join(["python", "-m", "server.loadtest", *sys.argv[1:]]),
        **dict(arguments.setting),
    }
    slow_readers = containers.count_slow_readers() if arguments.project else None
    return Findings(settings, headline, searches, storage, slow_readers)


def _search(
    what: str, note: str, sizes: tuple[int, int, int], measure: Callable[[int], Result]
) -> Search:
    first, largest, smallest = sizes
    results: list[tuple[int, Result]] = []

    def keep(size: int) -> Verdict:
        result = measure(size)
        results.append((size, result))
        return result.verdict

    limit = find_limit(min(first, largest), largest, smallest, keep)
    return Search(what, note, results, limit)


def _say(what: str) -> None:
    """Progress, apart from the report."""
    print(what, file=sys.stderr, flush=True)


def _allow_open_files() -> None:
    """Every editor needs one for its connection."""
    _, most = resource.getrlimit(resource.RLIMIT_NOFILE)
    wanted = OPEN_FILES if most == resource.RLIM_INFINITY else min(OPEN_FILES, most)
    resource.setrlimit(resource.RLIMIT_NOFILE, (wanted, most))


def _without_infinity(value: object) -> object:
    """The same with null for what never happened, because JSON has no infinity."""
    if isinstance(value, float) and math.isinf(value):
        return None
    if isinstance(value, dict):
        return {key: _without_infinity(each) for key, each in value.items()}
    if isinstance(value, list | tuple):
        return [_without_infinity(each) for each in value]
    return value


def _setting(text: str) -> tuple[str, str]:
    name, separator, value = text.partition("=")
    if not separator:
        raise argparse.ArgumentTypeError("must look like NAME=VALUE")
    return name, value


def _count(text: str) -> int:
    if (value := int(text)) < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return value


def _operations(text: str) -> int:
    if (value := int(text)) < SMALLEST_HISTORY:
        raise argparse.ArgumentTypeError(f"must be at least {SMALLEST_HISTORY}")
    return value


def _amount(text: str) -> float:
    if not 0 < (value := float(text)) < math.inf:
        raise argparse.ArgumentTypeError("must be above zero")
    return value


if __name__ == "__main__":
    main()
