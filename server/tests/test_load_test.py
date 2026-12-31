"""The load test: that it blames whoever was slow, and that its members speak the real protocol."""

import math
import multiprocessing
import os
import signal
import threading
import time
from array import array
from collections.abc import Callable
from random import Random

import psycopg
import pytest
from waypoint_core import Replica

from ..loadtest.arrivals import Arrivals, Author, Closures, Received, Report, merge
from ..loadtest.containers import Containers
from ..loadtest.load import Load
from ..loadtest.planning import Planner
from ..loadtest.report import Findings, Search, write_report
from ..loadtest.results import Percentiles, Result, Verdict, percentile
from ..loadtest.run import LoadTestError, Runner
from ..loadtest.search import Limit, find_limit
from ..loadtest.storage import measure_storage
from ..loadtest.trips import Trips
from .conftest import Server, StartServer

AUTHOR, OWN = "a1", "b2"
PAUSE_SECONDS = 0.6
LOAD = Load(trips=1, editors_per_trip=3, rate=20, seconds=2, warm_up_seconds=0.5)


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
    start_server: StartServer, runner_for: Callable[[Server], Runner]
) -> None:
    server = start_server()
    pausing = threading.Thread(target=_pause_when_edited, args=(server,))
    pausing.start()

    result = runner_for(server).run(LOAD)
    pausing.join()

    # A fifth of the two seconds. If editors waited for the server, it would be one operation each.
    assert result.everyone.p95 > PAUSE_SECONDS / 2
    assert result.everyone.p50 < PAUSE_SECONDS / 2
    assert result.verdict is Verdict.BEYOND


def test_a_pause_of_the_generator_is_not_blamed_on_the_server(
    start_server: StartServer, runner_for: Callable[[Server], Runner]
) -> None:
    server = start_server()
    pausing = threading.Thread(target=_pause_a_generator_when_edited, args=(server,))
    pausing.start()

    result = runner_for(server).run(LOAD)
    pausing.join()

    assert result.everyone.p99 > PAUSE_SECONDS / 2
    assert result.verdict is Verdict.GENERATOR


def test_members_come_back_after_losing_their_connection(
    start_server: StartServer, runner_for: Callable[[Server], Runner], postgres_url: str
) -> None:
    """The server closes every connection of a trip when it cannot store something."""
    server = start_server()

    def end_a_database_connection() -> None:
        server.wait_for_log("WebSocket /api/sync")
        time.sleep(2)
        with psycopg.connect(postgres_url, autocommit=True) as postgres:
            postgres.execute("ALTER TABLE operations RENAME TO operations_away")
            time.sleep(0.3)
            postgres.execute("ALTER TABLE operations_away RENAME TO operations")

    breaking = threading.Thread(target=end_a_database_connection)
    breaking.start()
    result = runner_for(server).run(LOAD)
    breaking.join()

    assert result.closures.closed + result.closures.cut_off >= 3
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


def test_one_miss_does_not_end_the_search() -> None:
    verdicts = iter([Verdict.BEYOND, Verdict.WITHIN, Verdict.WITHIN])

    assert find_limit(20, 40, 2, lambda _: next(verdicts)) == Limit(40, None)


def test_the_search_ends_where_the_generator_is_too_slow() -> None:
    def measure(size: int) -> Verdict:
        return Verdict.WITHIN if size < 80 else Verdict.GENERATOR

    limit = find_limit(20, 640, 2, measure)

    assert limit == Limit(within=40, beyond=None, generator_failed_at=80)
    search = Search("editors on one trip", "", [(80, _result(math.inf, 0, 1))], limit)
    report = write_report(Findings({}, None, [search], [], None))
    assert "The load generator was too slow for 80 editors on one trip" in report
    assert "It is at least 40." in report
    assert "| never |" in report


def _pause_when_edited(server: Server) -> None:
    server.wait_for_log("WebSocket /api/sync")
    time.sleep(2)
    server.process.send_signal(signal.SIGSTOP)
    time.sleep(PAUSE_SECONDS)
    server.process.send_signal(signal.SIGCONT)


def _pause_a_generator_when_edited(server: Server) -> None:
    server.wait_for_log("WebSocket /api/sync")
    time.sleep(2)
    [process, *_] = multiprocessing.active_children()
    assert process.pid
    os.kill(process.pid, signal.SIGSTOP)
    time.sleep(PAUSE_SECONDS)
    os.kill(process.pid, signal.SIGCONT)


def _report(arrivals: Arrivals) -> Report:
    return Report(arrivals, Closures(), {}, array("d"), array("d"), 0)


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
        cpus={},
    )
