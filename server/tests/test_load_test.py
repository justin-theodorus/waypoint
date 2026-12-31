"""The load test: that it blames whoever was slow, and that its members speak the real protocol."""

import contextlib
import math
import multiprocessing
import os
import signal
import time
from array import array
from collections import Counter
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from random import Random

import psycopg
import pytest
from waypoint_core import Replica

from ..loadtest.arrivals import Arrivals, Author, Closures, Received, Report, merge
from ..loadtest.containers import Containers
from ..loadtest.errors import LoadTestError
from ..loadtest.load import Load
from ..loadtest.planning import Planner
from ..loadtest.report import Findings, Search, write_report
from ..loadtest.results import Percentiles, Result, Verdict, percentile, summarize
from ..loadtest.run import Runner
from ..loadtest.search import Limit, find_limit
from ..loadtest.storage import measure_storage
from ..loadtest.trips import Trips
from .conftest import Server, StartServer

AUTHOR, OWN = "a1", "b2"
PAUSE_SECONDS = 0.6
START_TIMEOUT_SECONDS = 20
LOAD = Load(trips=1, editors_per_trip=3, rate=20, seconds=2, warm_up_seconds=0.5)
# Those of the new trip itself, and then some after the warm-up.
OPERATIONS_BEFORE_PAUSE = 17 + 45


@pytest.fixture
def runner_for(postgres_url: str) -> Callable[[Server], Runner]:
    def make(server: Server) -> Runner:
        return Runner(server.url, Trips(server.url, postgres_url), Containers(None), workers=2)

    return make


def test_every_operation_reaches_every_other_member(
    start_server: StartServer, runner_for: Callable[[Server], Runner]
) -> None:
    result = runner_for(start_server()).run(LOAD)

    measured = sum(
        offset >= LOAD.warm_up_seconds for each in range(3) for offset in LOAD.schedule(0, each)
    )
    assert result.operations == measured
    assert result.deliveries == measured * 2
    assert result.missing == 0
    assert result.closures == Closures()


def test_a_pause_of_the_server_shows_in_everything_that_was_due_meanwhile(
    start_server: StartServer, runner_for: Callable[[Server], Runner], postgres_url: str
) -> None:
    server = start_server()

    with _once_measured(postgres_url, lambda: _pause(server.process.pid)):
        result = runner_for(server).run(LOAD)

    # Almost a third of the two seconds. If editors waited, it would be one operation for each.
    assert result.everyone.p95 > PAUSE_SECONDS / 2
    assert result.everyone.p50 < PAUSE_SECONDS / 2
    assert result.verdict is Verdict.BEYOND


def test_a_pause_of_the_generator_is_not_blamed_on_the_server(
    start_server: StartServer, runner_for: Callable[[Server], Runner], postgres_url: str
) -> None:
    def pause_a_generator() -> None:
        [process, *_] = multiprocessing.active_children()
        assert process.pid
        _pause(process.pid)

    server = start_server()

    with _once_measured(postgres_url, pause_a_generator):
        result = runner_for(server).run(LOAD)

    assert result.everyone.p99 > PAUSE_SECONDS / 2
    assert result.verdict is Verdict.GENERATOR


def test_members_come_back_after_losing_their_connection(
    start_server: StartServer, runner_for: Callable[[Server], Runner], postgres_url: str
) -> None:
    """The server closes every connection of a trip when it cannot store something."""

    def break_storing() -> None:
        with psycopg.connect(postgres_url, autocommit=True) as postgres:
            postgres.execute("ALTER TABLE operations RENAME TO operations_away")
            time.sleep(0.3)
            postgres.execute("ALTER TABLE operations_away RENAME TO operations")

    server = start_server()

    with _once_measured(postgres_url, break_storing):
        result = runner_for(server).run(LOAD)

    assert result.closures.closed + result.closures.cut_off >= LOAD.editors
    assert result.missing == 0


def test_a_server_that_refuses_fails_the_run(
    start_server: StartServer, postgres_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    server = start_server()
    trips = Trips(server.url, postgres_url)
    create = trips.create

    def create_and_remove_a_member(count: int, editors: int) -> object:
        seats = create(count, editors)
        with psycopg.connect(postgres_url) as postgres:
            postgres.execute("DELETE FROM members WHERE user_id = %s", [seats[0][1].user_id])
        return seats

    monkeypatch.setattr(trips, "create", create_and_remove_a_member)

    with pytest.raises(LoadTestError, match="no_access"):
        Runner(server.url, trips, Containers(None), workers=1).run(LOAD)


def test_storage_is_measured_for_a_trip_of_each_length(server: Server, postgres_url: str) -> None:
    trips = Trips(server.url, postgres_url)

    short, long = measure_storage(trips, postgres_url, [150, 600])

    assert (short.operations, long.operations) == (150, 600)
    assert long.operation_bytes > short.operation_bytes > 0
    assert long.snapshot_operations < 600
    assert long.snapshot_bytes < long.operation_bytes


def test_a_schedule_is_fixed_and_keeps_the_rate() -> None:
    load = Load(trips=2, editors_per_trip=3, rate=2, seconds=10, warm_up_seconds=1)

    offsets = load.schedule(1, 2)

    assert offsets == load.schedule(1, 2) != load.schedule(1, 1)
    assert [int(offset * 2) for offset in offsets] == list(range(22))


def test_every_kind_of_change_is_planned() -> None:
    [first, second] = replicas = [Replica("a1", "a1"), Replica("b2", "b2")]
    second.receive([first.add_day(after=None, now_ms=1)])
    planner = Planner(replicas, max_stops=20, random=Random(7))

    kinds = {type(planner.change(replicas[n % 2], n).change).__name__ for n in range(500)}

    assert first.trip() == second.trip()
    assert kinds == {
        *("AddStop", "SetStopField", "MoveStop", "SetVote", "DeleteStop"),
        *("AddTraveller", "AddExpense", "CorrectExpense"),
    }


def test_what_a_member_already_has_does_not_count_again() -> None:
    arrivals = Arrivals({AUTHOR: Author(due=[1.0, 2.0, 3.0], first_measured=1)})
    received = Received(arrivals, OWN)

    received.take(AUTHOR, 1, 1.5)
    received.take(AUTHOR, 3, 3.5)
    assert received.version_vector == {AUTHOR: 1}
    received.take(AUTHOR, 3, 9.0)
    received.take_covered({AUTHOR: 3}, 4.0)

    assert received.version_vector == {AUTHOR: 3}
    assert received.from_others == 3
    assert list(arrivals.latencies) == [0.5, 2.0]


def test_an_operation_that_misses_a_member_took_forever() -> None:
    """Two processes with a member each, one of which never got the second operation."""
    here = Arrivals({AUTHOR: Author(due=[1.0, 2.0], first_measured=0)})
    there = Arrivals({AUTHOR: Author(due=[1.0, 2.0], first_measured=0)})
    here.note(AUTHOR, 1, 1.1)
    here.note(AUTHOR, 2, 2.1)
    there.note(AUTHOR, 1, 1.4)

    each, everyone = merge([_report(here), _report(there)], others=2)

    assert each == pytest.approx([0.1, 0.1, 0.4, math.inf])
    assert everyone == pytest.approx([0.4, math.inf])


def test_short_pauses_of_several_processes_add_up() -> None:
    """Each pauses for less than a hundredth of the time, but every operation needs all of them."""
    reports = []
    for process in range(3):
        arrivals = Arrivals({AUTHOR: Author(due=[1.0], first_measured=0)})
        arrivals.note(AUTHOR, 1, 1.5)
        lag = array("d", [0.0] * 1000)
        for moment in range(9):
            lag[process * 100 + moment] = 0.4
        report = _report(arrivals, lag)
        report.made_late.append(0.0)
        reports.append(report)

    result = summarize(Load(1, 4, 1, 1, 0), reports, {})

    assert result.lag == 0.4
    assert result.verdict is Verdict.GENERATOR


@pytest.mark.parametrize(
    ("share", "expected"), [(0.5, 50), (0.95, 95), (0.99, 99), (0.001, 1), (1, 100)]
)
def test_percentiles_are_measured_values(share: float, expected: int) -> None:
    assert percentile(range(1, 101), share) == expected


@pytest.mark.parametrize(
    ("p99", "own_delay", "cpu_share", "expected"),
    [
        (0.2, 0.0, 0.1, Verdict.WITHIN),
        # Whatever the generator adds, the servers were fast enough.
        (0.2, 0.1, 1.0, Verdict.WITHIN),
        (0.3, 0.05, 0.1, Verdict.BEYOND),
        (0.3, 0.15, 0.1, Verdict.GENERATOR),
        (0.3, 0.0, 0.95, Verdict.GENERATOR),
        (math.inf, 0.05, 0.1, Verdict.BEYOND),
    ],
)
def test_the_verdict_says_who_was_too_slow(
    p99: float, own_delay: float, cpu_share: float, expected: Verdict
) -> None:
    assert _result(p99, own_delay, cpu_share).verdict is expected


@pytest.mark.parametrize(
    ("capacity", "expected"),
    [
        (100, Limit(within=100, beyond=110)),
        (7, Limit(within=7, beyond=8)),
        (1, Limit(within=None, beyond=2)),
        (1000, Limit(within=640, beyond=None)),
    ],
)
def test_the_search_narrows_down_the_limit(capacity: int, expected: Limit) -> None:
    def measure(size: int) -> Verdict:
        return Verdict.WITHIN if size <= capacity else Verdict.BEYOND

    assert find_limit(20, 640, 2, measure) == expected


def test_a_load_is_over_the_target_if_two_of_three_tries_are() -> None:
    over, within = Verdict.BEYOND, Verdict.WITHIN
    disturbed = iter([over, within, within, within])
    too_much = iter([within, over, within, over])

    assert find_limit(20, 40, 2, lambda _: next(disturbed)) == Limit(40, None)
    assert find_limit(1, 2, 1, lambda _: next(too_much)) == Limit(1, 2)


def test_the_search_ends_where_the_generator_is_too_slow() -> None:
    def measure(size: int) -> Verdict:
        return Verdict.WITHIN if size < 80 else Verdict.GENERATOR

    limit = find_limit(20, 640, 2, measure)

    assert limit == Limit(within=40, beyond=None, generator_failed_at=80)
    search = Search("editors on one trip", "", [(80, _result(math.inf, 0, 1))], limit)
    report = write_report(Findings({}, searches=[search]))
    assert "The load generator was too slow for 80 editors on one trip" in report
    assert "It is at least 40." in report
    assert "| never |" in report


def _wait_until_measured(postgres_url: str, trip_count: int) -> None:
    """Until the editors of a trip made after these have made more than in the warm-up."""
    deadline = time.monotonic() + START_TIMEOUT_SECONDS
    with psycopg.connect(postgres_url, autocommit=True) as postgres:
        while time.monotonic() < deadline:
            row = postgres.execute(
                """
                SELECT sum(last_seq) FROM replicas JOIN trips ON trips.id = trip_id
                WHERE created_at = (SELECT max(created_at) FROM trips)
                  AND (SELECT count(*) FROM trips) > %s
                """,
                [trip_count],
            ).fetchone()
            if row and (row[0] or 0) > OPERATIONS_BEFORE_PAUSE:
                return
            time.sleep(0.02)
    pytest.fail("the editors did not start")


def _count_trips(postgres_url: str) -> int:
    with psycopg.connect(postgres_url) as postgres:
        row = postgres.execute("SELECT count(*) FROM trips").fetchone()
        assert row
        return int(row[0])


@contextlib.contextmanager
def _once_measured(postgres_url: str, act: Callable[[], None]) -> Iterator[None]:
    """Do this in the middle of the run inside."""
    trip_count = _count_trips(postgres_url)
    with ThreadPoolExecutor(max_workers=1) as pool:

        def wait_and_act() -> None:
            _wait_until_measured(postgres_url, trip_count)
            act()

        acting = pool.submit(wait_and_act)
        yield
        acting.result()


def _pause(process_id: int) -> None:
    os.kill(process_id, signal.SIGSTOP)
    time.sleep(PAUSE_SECONDS)
    os.kill(process_id, signal.SIGCONT)


def _report(arrivals: Arrivals, lag: "array[float] | None" = None) -> Report:
    return Report(arrivals, Closures(), {}, array("d"), lag or array("d"), Counter(), 0)


def _result(p99: float, own_delay: float, cpu_share: float) -> Result:
    return Result(
        load=Load(1, 20, 1, 10, 1),
        everyone=Percentiles(0.01, 0.02, p99),
        each=Percentiles(0.01, 0.02, p99),
        operations=200,
        deliveries=3800,
        missing=0,
        closures=Closures(),
        made_late=own_delay / 2,
        lag=own_delay / 2,
        generator_cpu_share=cpu_share,
        kinds={},
        cpus={},
    )
