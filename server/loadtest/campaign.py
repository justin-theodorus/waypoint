"""All parts of a load test, one after another."""

import sys
from argparse import Namespace
from collections.abc import Callable, Mapping

from .containers import Containers
from .errors import LoadTestError
from .load import Load
from .machine import load_average
from .report import Findings, Search
from .results import Result, Verdict
from .run import Runner
from .search import find_limit
from .storage import measure_storage
from .trips import Trips

SMALLEST_TRIP = 2


class Campaign:
    """Does what the arguments ask for, and keeps what it found if a later part goes wrong."""

    def __init__(
        self, arguments: Namespace, database_url: str, settings: Mapping[str, str]
    ) -> None:
        self._arguments = arguments
        self._database_url = database_url
        self._trips = Trips(arguments.url, database_url)
        self._containers = Containers(arguments.project)
        self._runner = Runner(arguments.url, self._trips, self._containers, arguments.processes)
        self.findings = Findings({**settings, "Load average before": load_average()})

    def run(self, parts: list[str]) -> None:
        """Do these parts. Raises LoadTestError if one goes wrong."""
        does = {
            "headline": self._measure_headline,
            "editors": self._add_editors,
            "trips": self._add_trips,
            "storage": self._measure_storage,
        }
        try:
            for name, do in does.items():
                if name in parts:
                    do()
            if self._arguments.project:
                self.findings.slow_readers = self._containers.count_slow_readers()
        finally:
            self.findings.settings["Load average after"] = load_average()
        headline = self.findings.headline
        if headline and headline.missing:
            raise LoadTestError("some operations of the headline run did not reach everyone")

    def _measure_headline(self) -> None:
        self.findings.headline = self._measure(1, self._arguments.editors, self._arguments.seconds)

    def _add_editors(self) -> None:
        seconds = self._arguments.step_seconds
        self._search(
            Search(
                "editors on one trip",
                f"Operations per second of each editor: {self._arguments.rate:g}, for "
                f"{seconds:g} seconds. Everyone gets the operations of everyone else.",
            ),
            sizes=(self._arguments.editors, self._arguments.max_editors, SMALLEST_TRIP),
            measure=lambda size: self._measure(1, size, seconds),
        )

    def _add_trips(self) -> None:
        seconds, editors = self._arguments.step_seconds, self._arguments.editors_per_trip
        self._search(
            Search(
                "trips",
                f"Each trip has {editors} editors of its own. Operations per second of each "
                f"editor: {self._arguments.rate:g}, for {seconds:g} seconds.",
            ),
            sizes=(self._arguments.first_trips, self._arguments.max_trips, 1),
            measure=lambda size: self._measure(size, editors, seconds),
        )

    def _measure_storage(self) -> None:
        _say(f"a trip with up to {max(self._arguments.storage)} operations")
        self.findings.storage = measure_storage(
            self._trips, self._database_url, self._arguments.storage
        )

    def _search(
        self, search: Search, sizes: tuple[int, int, int], measure: Callable[[int], Result]
    ) -> None:
        self.findings.searches.append(search)
        first, largest, smallest = sizes

        def keep(size: int) -> Verdict:
            result = measure(size)
            search.results.append((size, result))
            return result.verdict

        search.limit = find_limit(min(first, largest), largest, smallest, keep)

    def _measure(self, trips: int, editors: int, seconds: float) -> Result:
        arguments = self._arguments
        load = Load(trips, editors, arguments.rate, seconds, arguments.warm_up_seconds)
        _say(f"trips: {trips}, editors on each: {editors}, seconds: {seconds:g}")
        result = self._runner.run(load)
        _say(f"  p99 {result.everyone.p99 * 1000:.0f} ms, {result.verdict}")
        return result


def _say(what: str) -> None:
    """Progress, apart from the report."""
    print(what, file=sys.stderr, flush=True)
