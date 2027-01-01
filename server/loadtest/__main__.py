"""Measure running servers. scripts/load-test.sh starts some, runs this and removes them.

WAYPOINT_DATABASE_URL must be their database. Users and trips made for the test stay there.
"""

import argparse
import math
import os
import resource
import shlex
import signal
import sys
from datetime import UTC, datetime

from waypoint_server.history import MAX_TRIP_OPERATIONS

from .campaign import SMALLEST_TRIP, Campaign
from .errors import LoadTestError
from .machine import describe_docker, describe_machine
from .report import write_report

PARTS = ["headline", "editors", "trips", "storage"]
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
    arguments = _read_arguments()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    _allow_open_files()
    campaign = Campaign(arguments, os.environ["WAYPOINT_DATABASE_URL"], _describe(arguments))
    failure = None
    try:
        campaign.run(arguments.only or PARTS)
    except LoadTestError as error:
        failure = f"load test failed: {error}"
    # Also what was measured before a failure.
    print(write_report(campaign.findings), flush=True)
    sys.exit(failure)


def _read_arguments() -> argparse.Namespace:
    parser = _make_parser()
    if "--short" in sys.argv:
        parser.set_defaults(**SHORT)
    arguments = parser.parse_args()
    if min(arguments.editors, arguments.max_editors, arguments.editors_per_trip) < SMALLEST_TRIP:
        parser.error("a trip needs at least two editors, so that operations have someone to reach")
    if arguments.rate * min(arguments.seconds, arguments.step_seconds) < 1:
        parser.error("every editor must make at least one operation in each run")
    if not os.environ.get("WAYPOINT_DATABASE_URL"):
        parser.error("WAYPOINT_DATABASE_URL is not set")
    return arguments


def _make_parser() -> argparse.ArgumentParser:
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
    parser.add_argument("--step-seconds", type=_amount, default=10.0, help="for each other load")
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
    return parser


def _describe(arguments: argparse.Namespace) -> dict[str, str]:
    return {
        "Started": f"{datetime.now(UTC):%Y-%m-%d %H:%M} UTC",
        **describe_machine(),
        **(describe_docker() if arguments.project else {}),
        "Processes of the load generator": str(arguments.processes),
        "Warm-up": f"{arguments.warm_up_seconds:g} seconds before each run, not measured",
        "Command": shlex.join(["python", "-m", "server.loadtest", *sys.argv[1:]]),
        **dict(arguments.setting),
    }


def _allow_open_files() -> None:
    """Every editor needs one for its connection."""
    _, most = resource.getrlimit(resource.RLIMIT_NOFILE)
    wanted = OPEN_FILES if most == resource.RLIM_INFINITY else min(OPEN_FILES, most)
    resource.setrlimit(resource.RLIMIT_NOFILE, (wanted, most))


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
    if value > MAX_TRIP_OPERATIONS:
        raise argparse.ArgumentTypeError(f"a trip has at most {MAX_TRIP_OPERATIONS}")
    return value


def _amount(text: str) -> float:
    if not 0 < (value := float(text)) < math.inf:
        raise argparse.ArgumentTypeError("must be above zero")
    return value


if __name__ == "__main__":
    main()
