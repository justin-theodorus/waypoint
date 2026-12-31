from collections.abc import Callable
from itertools import permutations

import pytest
from hypothesis import given
from hypothesis import strategies as st
from waypoint_core import (
    AddDay,
    AddStop,
    Change,
    DeleteStop,
    Location,
    MoveStop,
    Operation,
    OperationId,
    Place,
    Replica,
    SetStopField,
    Stop,
    Timestamp,
)

ALICE = "a11ce0"
BOB = "b0b000"
KYOTO = Location(latitude_e6=35_011_600, longitude_e6=135_768_100)

lengths = st.integers(min_value=1, max_value=4)


def make_replicas(
    *stop_counts: int, ideas: int = 0
) -> tuple[Replica, Replica, list[OperationId], list[OperationId]]:
    """Two replicas with one day for each count, holding that many stops, and stops in Ideas.

    Also returns the IDs of the days, and of the stops in the order they show, Ideas last.
    """
    a, b = Replica("a", ALICE), Replica("b", BOB)
    days: list[OperationId] = []
    stops: list[OperationId] = []
    for count in stop_counts:
        days.append(a.add_day(after=days[-1] if days else None, now_ms=1).id)
        stops += add_run(a, days[-1], None, count, back_to_front=False)
    stops += add_run(a, None, None, ideas, back_to_front=False)
    exchange(a, b)
    return a, b, days, stops


def exchange(first: Replica, second: Replica) -> None:
    second.receive(first.missing_from(second.version_vector()))
    first.receive(second.missing_from(first.version_vector()))


def add_run(
    replica: Replica,
    day: OperationId | None,
    spot: OperationId | None,
    length: int,
    *,
    back_to_front: bool,
) -> list[OperationId]:
    """Add stops one by one after spot, and return their IDs in the order they show."""
    run: list[OperationId] = []
    for _ in range(length):
        after = spot if back_to_front or not run else run[-1]
        stop = replica.add_stop(day=day, after=after, now_ms=1).id
        run = [stop, *run] if back_to_front else [*run, stop]
    return run


def layout(replica: Replica) -> list[list[OperationId]]:
    """The stops of each day in order, with Ideas last."""
    trip = replica.trip()
    return [
        [stop.id for stop in stops] for stops in (*(day.stops for day in trip.days), trip.ideas)
    ]


def only_stop(replica: Replica) -> Stop:
    trip = replica.trip()
    [stop] = [stop for stops in (*(day.stops for day in trip.days), trip.ideas) for stop in stops]
    return stop


def test_a_stop_can_be_added_anywhere_in_a_day_or_ideas() -> None:
    a, b, [day], [first, last, idea] = make_replicas(2, ideas=1)

    front = a.add_stop(day=day, after=None, now_ms=1).id
    middle = a.add_stop(day=day, after=first, now_ms=1).id
    end = a.add_stop(day=day, after=last, now_ms=1).id
    other_idea = a.add_stop(day=None, after=idea, now_ms=1).id
    exchange(a, b)

    assert layout(a) == layout(b) == [[front, first, middle, last, end], [idea, other_idea]]


def test_a_new_stop_has_no_details() -> None:
    replica, _, _, [stop] = make_replicas(ideas=1)

    assert only_stop(replica) == Stop(
        id=stop,
        name=None,
        time=None,
        notes=None,
        link=None,
        location=None,
        yes_votes=(),
        no_votes=(),
    )


def test_concurrent_changes_to_different_fields_all_survive() -> None:
    a, b, _, [stop] = make_replicas(1)
    a.set_stop_field(stop, "name", "Ramen", now_ms=1)
    a.set_stop_field(stop, "link", "https://example.com", now_ms=1)
    a.set_stop_location(stop, KYOTO, now_ms=1)
    b.set_stop_field(stop, "time", "19:30", now_ms=9000)
    b.set_stop_field(stop, "notes", "Cash only", now_ms=9000)

    exchange(a, b)

    assert only_stop(a) == only_stop(b)
    assert only_stop(a) == Stop(
        stop, "Ramen", "19:30", "Cash only", "https://example.com", KYOTO, (), ()
    )


def test_the_later_change_to_one_field_wins() -> None:
    a, b, _, [stop] = make_replicas(1)
    a.set_stop_field(stop, "name", "later", now_ms=2000)
    b.set_stop_field(stop, "name", "earlier", now_ms=1000)
    a.set_stop_location(stop, None, now_ms=2000)
    b.set_stop_location(stop, KYOTO, now_ms=1000)

    exchange(a, b)

    assert only_stop(a) == only_stop(b)
    assert (only_stop(a).name, only_stop(a).location) == ("later", None)


def test_the_same_field_of_two_stops_is_separate() -> None:
    replica, _, _, [first, second] = make_replicas(ideas=2)

    replica.set_stop_field(first, "name", "Ramen", now_ms=1)
    replica.set_stop_field(second, "name", "Temple", now_ms=1)

    assert [stop.name for stop in replica.trip().ideas] == ["Ramen", "Temple"]


def test_a_field_can_be_cleared() -> None:
    a, b, _, [stop] = make_replicas(1)
    a.set_stop_field(stop, "time", "19:30", now_ms=1)
    a.set_stop_location(stop, KYOTO, now_ms=1)

    a.set_stop_field(stop, "time", None, now_ms=1)
    a.set_stop_location(stop, None, now_ms=1)
    exchange(a, b)

    assert only_stop(a) == only_stop(b) == Stop(stop, None, None, None, None, None, (), ())


def test_a_stop_moves_within_a_day_to_another_day_and_to_ideas() -> None:
    a, b, [monday, tuesday], [first, second, third] = make_replicas(2, 1)

    a.move_stop(first, day=monday, after=second, now_ms=1)
    assert layout(a) == [[second, first], [third], []]

    a.move_stop(first, day=tuesday, after=None, now_ms=1)
    assert layout(a) == [[second], [first, third], []]

    a.move_stop(first, day=None, after=None, now_ms=1)
    assert layout(a) == [[second], [third], [first]]

    exchange(a, b)
    assert layout(b) == layout(a)


def test_moving_a_stop_is_one_operation_and_keeps_its_details() -> None:
    a, b, [day], [stop] = make_replicas(0, ideas=1)
    a.set_stop_field(stop, "name", "Ramen", now_ms=1)
    exchange(a, b)
    before = a.version_vector()

    move = a.move_stop(stop, day=day, after=None, now_ms=1)

    assert a.missing_from(before) == [move]
    assert isinstance(move.change, MoveStop)
    b.receive([move])
    assert layout(b) == [[stop], []]
    assert only_stop(b).name == "Ramen"


def test_moving_a_stop_after_itself_changes_nothing() -> None:
    replica, _, [day], stops = make_replicas(3)

    replica.move_stop(stops[1], day=day, after=stops[1], now_ms=1)

    assert layout(replica) == [stops, []]


def test_a_day_moves_with_its_stops() -> None:
    a, b, [monday, tuesday], [first, second, third] = make_replicas(2, 1)
    a.move_day(monday, after=tuesday, now_ms=1)
    added = b.add_stop(day=monday, after=second, now_ms=1).id

    exchange(a, b)

    assert layout(a) == layout(b) == [[third], [first, second, added], []]


@pytest.mark.parametrize(("other_ms", "is_scheduled"), [(1000, True), (9000, False)])
def test_concurrent_moves_of_a_stop_leave_one_copy_where_the_later_move_put_it(
    other_ms: int, is_scheduled: bool
) -> None:
    a, b, [_, tuesday], [first, second] = make_replicas(2, 0)
    a.move_stop(first, day=tuesday, after=None, now_ms=5000)
    b.move_stop(first, day=None, after=None, now_ms=other_ms)

    exchange(a, b)

    assert layout(a) == layout(b)
    assert layout(a) == ([[second], [first], []] if is_scheduled else [[second], [], [first]])


@pytest.mark.parametrize("other_ms", [1000, 9000])
def test_delete_wins_over_concurrent_changes_and_a_restore_brings_them_back(other_ms: int) -> None:
    a, b, [_, tuesday], [stop] = make_replicas(1, 0)
    a.delete_stop(stop, now_ms=5000)
    b.set_stop_field(stop, "name", "Ramen", now_ms=other_ms)
    b.set_stop_location(stop, KYOTO, now_ms=other_ms)
    b.move_stop(stop, day=tuesday, after=None, now_ms=other_ms)

    exchange(a, b)
    assert layout(a) == layout(b) == [[], [], []]

    a.restore_stop(stop, now_ms=1)
    exchange(a, b)
    assert layout(a) == layout(b) == [[], [stop], []]
    assert only_stop(a) == only_stop(b) == Stop(stop, "Ramen", None, None, None, KYOTO, (), ())


@pytest.mark.parametrize(("delete_ms", "is_shown"), [(1000, True), (9000, False)])
def test_the_later_of_a_restore_and_a_concurrent_delete_wins(
    delete_ms: int, is_shown: bool
) -> None:
    a, b, _, [stop] = make_replicas(ideas=1)
    a.delete_stop(stop, now_ms=1)
    a.restore_stop(stop, now_ms=5000)
    b.delete_stop(stop, now_ms=delete_ms)

    exchange(a, b)

    assert layout(a) == layout(b) == [[stop] if is_shown else []]


def test_the_stops_of_a_deleted_day_are_in_ideas_until_it_is_restored() -> None:
    a, b, [monday, _], [first, second, third, idea] = make_replicas(2, 1, ideas=1)
    before = a.version_vector()

    delete = a.delete_day(monday, now_ms=1)
    exchange(a, b)
    assert a.missing_from(before) == [delete]
    assert layout(a) == layout(b) == [[third], [idea, first, second]]

    b.restore_day(monday, now_ms=1)
    exchange(a, b)
    assert layout(a) == layout(b) == [[first, second], [third], [idea]]


def test_the_stops_of_several_deleted_days_follow_ideas_day_by_day() -> None:
    replica, _, [monday, tuesday], [first, second, idea] = make_replicas(1, 1, ideas=1)

    replica.delete_day(tuesday, now_ms=1)
    replica.delete_day(monday, now_ms=1)

    assert layout(replica) == [[idea, first, second]]


def test_a_stop_added_to_a_day_while_it_is_deleted_is_in_ideas_and_returns_with_the_day() -> None:
    a, b, [day], [first, idea] = make_replicas(1, ideas=1)
    a.delete_day(day, now_ms=1)
    added = b.add_stop(day=day, after=first, now_ms=1).id
    b.move_stop(idea, day=day, after=added, now_ms=1)
    made = {**b.version_vector(), **a.version_vector()}

    exchange(a, b)
    assert layout(a) == layout(b) == [[first, added, idea]]
    assert a.version_vector() == b.version_vector() == made

    a.restore_day(day, now_ms=1)
    exchange(a, b)
    assert layout(a) == layout(b) == [[first, added, idea], []]


def test_a_deleted_stop_of_a_deleted_day_stays_deleted() -> None:
    replica, _, [day], [first, second] = make_replicas(2)
    replica.delete_stop(first, now_ms=1)
    replica.delete_day(day, now_ms=1)
    assert layout(replica) == [[second]]

    replica.restore_stop(first, now_ms=1)
    assert layout(replica) == [[first, second]]

    replica.restore_day(day, now_ms=1)
    assert layout(replica) == [[first, second], []]


def test_a_stop_put_between_those_of_a_deleted_day_stays_in_ideas_when_the_day_returns() -> None:
    a, b, [day], [first, second, idea] = make_replicas(2, ideas=1)
    a.delete_day(day, now_ms=1)

    added = a.add_stop(day=None, after=first, now_ms=1).id
    a.move_stop(idea, day=None, after=second, now_ms=1)
    exchange(a, b)
    assert layout(a) == layout(b) == [[first, added, second, idea]]

    a.restore_day(day, now_ms=1)
    exchange(a, b)
    assert layout(a) == layout(b) == [[first, second], [added, idea]]


def test_moving_a_day_never_reorders_ideas() -> None:
    a, b, [monday, tuesday], [first, second] = make_replicas(1, 1)
    a.delete_day(monday, now_ms=1)
    a.delete_day(tuesday, now_ms=1)
    after_first = a.add_stop(day=None, after=first, now_ms=1).id
    after_second = a.add_stop(day=None, after=second, now_ms=1).id
    a.restore_day(monday, now_ms=1)
    a.restore_day(tuesday, now_ms=1)

    a.move_day(monday, after=tuesday, now_ms=1)
    exchange(a, b)

    assert layout(a) == layout(b) == [[second], [first], [after_first, after_second]]


def test_a_stop_of_a_deleted_day_that_moves_within_ideas_no_longer_belongs_to_the_day() -> None:
    a, b, [day], [first, second] = make_replicas(2)
    a.delete_day(day, now_ms=1)

    a.move_stop(first, day=None, after=second, now_ms=1)
    assert layout(a) == [[second, first]]

    a.restore_day(day, now_ms=1)
    exchange(a, b)
    assert layout(a) == layout(b) == [[second], [first]]


@given(
    stop_count=st.integers(min_value=0, max_value=3),
    spot_index=st.integers(min_value=0, max_value=3),
    is_in_ideas=st.booleans(),
    is_day_deleted=st.booleans(),
    has_deleted_stop=st.booleans(),
    length_a=lengths,
    length_b=lengths,
    a_back_to_front=st.booleans(),
    b_back_to_front=st.booleans(),
)
def test_runs_added_at_the_same_spot_do_not_interleave(
    stop_count: int,
    spot_index: int,
    is_in_ideas: bool,
    is_day_deleted: bool,
    has_deleted_stop: bool,
    length_a: int,
    length_b: int,
    a_back_to_front: bool,
    b_back_to_front: bool,
) -> None:
    a, b, days, stops = make_replicas(*([] if is_in_ideas else [stop_count]), ideas=0)
    if is_in_ideas:
        stops = add_run(a, None, None, stop_count, back_to_front=False)
    day = None if is_in_ideas else days[0]
    spots = [None, *stops]
    spot = spots[min(spot_index, stop_count)]
    if has_deleted_stop:
        a.delete_stop(a.add_stop(day=day, after=spot, now_ms=1).id, now_ms=1)
    exchange(a, b)

    run_a = add_run(a, day, spot, length_a, back_to_front=a_back_to_front)
    run_b = add_run(b, day, spot, length_b, back_to_front=b_back_to_front)
    if day is not None and is_day_deleted:
        a.delete_day(day, now_ms=1)
    exchange(a, b)

    split = spots.index(spot)
    before, after = stops[:split], stops[split:]
    assert layout(a) == layout(b)
    [shown] = [stops for stops in layout(a) if stops]
    assert shown in ([*before, *run_a, *run_b, *after], [*before, *run_b, *run_a, *after])


def test_an_operation_is_held_until_the_ones_it_refers_to_arrive() -> None:
    a, b, _, _ = make_replicas()
    day = a.add_day(after=None, now_ms=1)
    b.receive([day])
    stop = b.add_stop(day=day.id, after=None, now_ms=1)
    a.receive([stop])
    name = a.set_stop_field(stop.id, "name", "Ramen", now_ms=1)

    for arrivals in permutations([day, stop, name]):
        reader = Replica("c", BOB)
        reader.receive([stop, name, name])
        assert reader.version_vector() == {}

        reader.receive(arrivals)
        assert layout(reader) == [[stop.id], []]
        assert only_stop(reader).name == "Ramen"
        assert reader.version_vector() == {"a": 2, "b": 1}


def test_an_operation_that_refers_to_the_wrong_kind_has_no_effect() -> None:
    a, _, [monday, tuesday], [stop, idea] = make_replicas(1, 0, ideas=1)
    front = Place(None, "right")
    changes: list[Change] = [
        AddStop(stop, front),
        AddStop(None, Place(monday, "right")),
        AddDay(Place(stop, "right")),
        MoveStop(monday, None, front),
        MoveStop(stop, idea, front),
        # A place that belongs to another day, or to Ideas.
        MoveStop(idea, tuesday, Place(stop, "right")),
        MoveStop(stop, monday, Place(idea, "right")),
        SetStopField(monday, "name", "Monday"),
        DeleteStop(monday),
        # The first of these made no stop, so there is nothing to move or to follow.
        MoveStop(OperationId("e", 1), None, front),
        AddStop(None, Place(OperationId("e", 1), "right")),
    ]
    malformed = [
        Operation(OperationId("e", seq), Timestamp(9000, seq), BOB, change)
        for seq, change in enumerate(changes, start=1)
    ]

    for arrivals in (malformed, malformed[::-1]):
        reader = Replica("c", BOB)
        reader.receive([*arrivals, *a.missing_from({})])
        assert reader.trip() == a.trip()
        assert reader.version_vector() == {**a.version_vector(), "e": len(changes)}


@pytest.mark.parametrize(
    "change",
    [
        lambda replica, stop: replica.move_stop(stop, day=None, after=None, now_ms=1),
        lambda replica, stop: replica.add_stop(day=None, after=stop, now_ms=1),
        lambda replica, stop: replica.set_stop_field(stop, "name", "Ramen", now_ms=1),
        lambda replica, stop: replica.set_stop_location(stop, KYOTO, now_ms=1),
        lambda replica, stop: replica.delete_stop(stop, now_ms=1),
    ],
)
def test_refuses_to_change_a_stop_that_is_not_on_the_trip(
    change: Callable[[Replica, OperationId], Operation],
) -> None:
    replica, _, _, [stop] = make_replicas(ideas=1)
    replica.delete_stop(stop, now_ms=1)
    before = replica.version_vector()

    for missing in (stop, OperationId("c", 1)):
        with pytest.raises(ValueError, match="stop is not on the trip"):
            change(replica, missing)

    assert replica.version_vector() == before


def test_refuses_to_put_a_stop_in_a_day_that_is_not_on_the_trip() -> None:
    replica, _, [day], [stop] = make_replicas(1)
    replica.delete_day(day, now_ms=1)

    for missing in (day, OperationId("c", 1)):
        with pytest.raises(ValueError, match="day is not on the trip"):
            replica.add_stop(day=missing, after=None, now_ms=1)
        with pytest.raises(ValueError, match="day is not on the trip"):
            replica.move_stop(stop, day=missing, after=None, now_ms=1)


def test_refuses_to_put_a_stop_after_one_that_is_somewhere_else() -> None:
    replica, _, [monday, _], [first, second, idea] = make_replicas(1, 1, ideas=1)

    for day, after in ((monday, second), (monday, idea), (None, first)):
        with pytest.raises(ValueError, match="somewhere else"):
            replica.add_stop(day=day, after=after, now_ms=1)


def test_refuses_to_restore_a_stop_that_is_not_deleted() -> None:
    replica, _, _, [stop] = make_replicas(ideas=1)

    for shown_or_unknown in (stop, OperationId("c", 1)):
        with pytest.raises(ValueError, match="not deleted"):
            replica.restore_stop(shown_or_unknown, now_ms=1)
