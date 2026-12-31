from collections.abc import Callable
from itertools import permutations

import pytest
from hypothesis import given
from hypothesis import strategies as st
from waypoint_core import (
    AddDay,
    Change,
    DeleteDay,
    MoveDay,
    Operation,
    OperationId,
    Place,
    Replica,
    Timestamp,
)

ALICE = "a11ce0"
BOB = "b0b000"

lengths = st.integers(min_value=1, max_value=4)


def make_replicas(day_count: int) -> tuple[Replica, Replica, list[OperationId]]:
    """Two replicas that both have the same days, and the IDs of those days in order."""
    a, b = Replica("a", ALICE), Replica("b", BOB)
    days = add_run(a, None, day_count, back_to_front=False)
    exchange(a, b)
    return a, b, days


def exchange(first: Replica, second: Replica) -> None:
    second.receive(first.missing_from(second.version_vector()))
    first.receive(second.missing_from(first.version_vector()))


def order(replica: Replica) -> list[OperationId]:
    return [day.id for day in replica.trip().days]


def dates(replica: Replica) -> list[str | None]:
    return [day.date for day in replica.trip().days]


def add_run(
    replica: Replica, spot: OperationId | None, length: int, *, back_to_front: bool
) -> list[OperationId]:
    """Add days one by one after spot, and return their IDs in the order they show."""
    run: list[OperationId] = []
    for _ in range(length):
        after = spot if back_to_front or not run else run[-1]
        day = replica.add_day(after=after, now_ms=1).id
        run = [day, *run] if back_to_front else [*run, day]
    return run


def test_a_day_can_be_added_anywhere_in_the_order() -> None:
    replica, _, [first, last] = make_replicas(2)

    front = replica.add_day(after=None, now_ms=1).id
    middle = replica.add_day(after=first, now_ms=1).id
    end = replica.add_day(after=last, now_ms=1).id

    assert order(replica) == [front, first, middle, last, end]


def test_a_day_keeps_its_id_when_other_days_come_and_go() -> None:
    a, b, [first, second] = make_replicas(2)

    added = a.add_day(after=None, now_ms=1).id
    a.delete_day(first, now_ms=1)
    exchange(a, b)

    assert order(a) == order(b) == [added, second]


def test_dates_follow_from_the_start_date_and_the_order() -> None:
    replica, _, [first, _, _] = make_replicas(3)
    assert dates(replica) == [None, None, None]

    replica.set_trip_field("start_date", "2028-02-28", now_ms=1)
    assert dates(replica) == ["2028-02-28", "2028-02-29", "2028-03-01"]

    replica.delete_day(first, now_ms=1)
    assert dates(replica) == ["2028-02-28", "2028-02-29"]


def test_changing_the_start_date_shifts_every_date_and_no_day() -> None:
    a, b, days = make_replicas(3)
    a.set_trip_field("start_date", "2026-04-03", now_ms=1)
    before = a.version_vector()

    a.set_trip_field("start_date", "2026-12-31", now_ms=2)
    exchange(a, b)

    assert len(a.missing_from(before)) == 1
    assert order(b) == days
    assert dates(b) == ["2026-12-31", "2027-01-01", "2027-01-02"]


def test_a_day_past_the_last_calendar_date_has_no_date() -> None:
    replica, _, _ = make_replicas(3)

    replica.set_trip_field("start_date", "9999-12-30", now_ms=1)

    assert dates(replica) == ["9999-12-30", "9999-12-31", None]


def test_moving_a_day_is_one_operation() -> None:
    a, b, [first, second, third] = make_replicas(3)
    before = a.version_vector()

    move = a.move_day(first, after=third, now_ms=1)

    assert a.missing_from(before) == [move]
    b.receive([move])
    assert order(a) == order(b) == [second, third, first]


def test_a_day_can_move_to_the_front_and_back() -> None:
    replica, _, [first, second, third] = make_replicas(3)

    replica.move_day(third, after=None, now_ms=1)
    assert order(replica) == [third, first, second]

    replica.move_day(third, after=second, now_ms=1)
    assert order(replica) == [first, second, third]


def test_moving_a_day_after_itself_changes_nothing() -> None:
    replica, _, days = make_replicas(3)

    replica.move_day(days[1], after=days[1], now_ms=1)

    assert order(replica) == days


def test_concurrent_moves_of_a_day_leave_one_copy_where_the_later_move_put_it() -> None:
    a, b, [first, second, third] = make_replicas(3)
    a.move_day(first, after=second, now_ms=2000)
    b.move_day(first, after=third, now_ms=1000)

    exchange(a, b)

    assert order(a) == order(b) == [second, first, third]


def test_a_day_added_after_one_that_moves_away_stays_where_it_was_added() -> None:
    a, b, [first, second, third] = make_replicas(3)
    a.move_day(first, after=third, now_ms=1)
    added = b.add_day(after=first, now_ms=1).id

    exchange(a, b)

    assert order(a) == order(b) == [added, second, third, first]


@pytest.mark.parametrize("move_ms", [1000, 9000])
def test_delete_wins_over_a_concurrent_move_whatever_the_clocks_say(move_ms: int) -> None:
    a, b, [first, second, third] = make_replicas(3)
    a.delete_day(first, now_ms=5000)
    b.move_day(first, after=third, now_ms=move_ms)

    exchange(a, b)

    assert order(a) == order(b) == [second, third]


def test_a_restored_day_is_where_the_winning_concurrent_move_put_it() -> None:
    a, b, [first, second, third] = make_replicas(3)
    a.move_day(first, after=second, now_ms=1000)
    a.delete_day(first, now_ms=1001)
    b.move_day(first, after=third, now_ms=2000)
    exchange(a, b)

    a.restore_day(first, now_ms=1)
    exchange(a, b)

    assert order(a) == order(b) == [second, third, first]


def test_a_day_can_be_deleted_again_after_a_restore() -> None:
    a, b, [first, second] = make_replicas(2)
    a.delete_day(first, now_ms=1)
    a.restore_day(first, now_ms=1)
    exchange(a, b)
    assert order(b) == [first, second]

    b.delete_day(first, now_ms=1)
    exchange(a, b)

    assert order(a) == order(b) == [second]


@pytest.mark.parametrize(("delete_ms", "is_shown"), [(1000, True), (9000, False)])
def test_the_later_of_a_restore_and_a_concurrent_delete_wins(
    delete_ms: int, is_shown: bool
) -> None:
    a, b, [day] = make_replicas(1)
    a.delete_day(day, now_ms=1)
    a.restore_day(day, now_ms=5000)
    b.delete_day(day, now_ms=delete_ms)

    exchange(a, b)

    assert order(a) == order(b) == ([day] if is_shown else [])


@given(
    day_count=st.integers(min_value=0, max_value=3),
    spot_index=st.integers(min_value=0, max_value=3),
    has_deleted_day=st.booleans(),
    length_a=lengths,
    length_b=lengths,
    a_back_to_front=st.booleans(),
    b_back_to_front=st.booleans(),
)
def test_runs_added_at_the_same_spot_do_not_interleave(
    day_count: int,
    spot_index: int,
    has_deleted_day: bool,
    length_a: int,
    length_b: int,
    a_back_to_front: bool,
    b_back_to_front: bool,
) -> None:
    a, b, days = make_replicas(day_count)
    spots = [None, *days]
    spot = spots[min(spot_index, day_count)]
    if has_deleted_day:
        a.delete_day(a.add_day(after=spot, now_ms=1).id, now_ms=1)
        exchange(a, b)

    run_a = add_run(a, spot, length_a, back_to_front=a_back_to_front)
    run_b = add_run(b, spot, length_b, back_to_front=b_back_to_front)
    exchange(a, b)

    split = spots.index(spot)
    before, after = days[:split], days[split:]
    assert order(a) == order(b)
    assert order(a) in ([*before, *run_a, *run_b, *after], [*before, *run_b, *run_a, *after])


def test_an_operation_is_held_until_the_ones_it_refers_to_arrive() -> None:
    a, b, _ = make_replicas(0)
    first = a.add_day(after=None, now_ms=1)
    b.receive([first])
    second = b.add_day(after=first.id, now_ms=1)
    a.receive([second])
    move = a.move_day(second.id, after=None, now_ms=1)

    for arrivals in permutations([first, second, move]):
        reader = Replica("c", BOB)
        reader.receive([second, move, move])
        assert reader.version_vector() == {}
        assert reader.missing_from({}) == []

        reader.receive(arrivals)
        assert order(reader) == [second.id, first.id]
        assert reader.version_vector() == {"a": 2, "b": 1}


def test_a_local_change_releases_an_operation_that_waits_for_it() -> None:
    replica, reader = Replica("a", ALICE), Replica("c", BOB)
    # Only a faulty replica refers to a day before it exists.
    early = Operation(OperationId("b", 1), Timestamp(1, 0), BOB, DeleteDay(OperationId("a", 1)))
    replica.receive([early])

    added = replica.add_day(after=None, now_ms=1)
    reader.receive([added, early])

    assert replica.trip() == reader.trip()
    assert replica.version_vector() == reader.version_vector() == {"a": 1, "b": 1}


def test_an_operation_that_refers_to_the_wrong_kind_has_no_effect() -> None:
    a, _, [day] = make_replicas(1)
    name = a.set_trip_field("name", "Japan", now_ms=1)
    changes: list[Change] = [
        AddDay(Place(name.id, "right")),
        MoveDay(day, Place(name.id, "right")),
        MoveDay(name.id, Place(day, "right")),
        DeleteDay(name.id),
        # The first of these made no day, so there is nothing to move or to follow.
        MoveDay(OperationId("e", 1), Place(None, "right")),
        AddDay(Place(OperationId("e", 1), "right")),
    ]
    malformed = [
        Operation(OperationId("e", seq), Timestamp(9000, seq), BOB, change)
        for seq, change in enumerate(changes, start=1)
    ]

    for arrivals in ([name, *malformed], [*reversed(malformed), name]):
        reader = Replica("c", BOB)
        reader.receive([*a.missing_from({}), *arrivals])
        assert order(reader) == [day]
        assert reader.version_vector() == {"a": 2, "e": len(changes)}


@pytest.mark.parametrize(
    "change",
    [
        lambda replica, day: replica.move_day(day, after=None, now_ms=1),
        lambda replica, day: replica.delete_day(day, now_ms=1),
        lambda replica, day: replica.add_day(after=day, now_ms=1),
    ],
)
def test_refuses_to_change_a_day_that_is_not_on_the_trip(
    change: Callable[[Replica, OperationId], Operation],
) -> None:
    replica, _, [day] = make_replicas(1)
    replica.delete_day(day, now_ms=1)
    before = replica.version_vector()

    for missing in (day, OperationId("c", 1)):
        with pytest.raises(ValueError, match="not on the trip"):
            change(replica, missing)

    assert replica.version_vector() == before


def test_refuses_to_restore_a_day_that_is_not_deleted() -> None:
    replica, _, [day] = make_replicas(1)

    for shown_or_unknown in (day, OperationId("c", 1)):
        with pytest.raises(ValueError, match="not deleted"):
            replica.restore_day(shown_or_unknown, now_ms=1)


def test_many_moves_of_one_day_can_be_read() -> None:
    replica, _, [first, second] = make_replicas(2)

    for _ in range(1000):
        replica.move_day(first, after=second, now_ms=1)
        replica.move_day(second, after=first, now_ms=1)

    assert order(replica) == [first, second]
