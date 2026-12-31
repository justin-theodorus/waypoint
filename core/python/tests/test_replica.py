from itertools import permutations

import pytest
from waypoint_core import (
    InvalidOperationError,
    Operation,
    OperationId,
    Replica,
    SetTripField,
    Timestamp,
    Trip,
)

ALICE = "a11ce0"
BOB = "b0b000"


def make_replicas() -> tuple[Replica, Replica]:
    return Replica("a", ALICE), Replica("b", BOB)


def exchange(first: Replica, second: Replica) -> None:
    second.receive(first.missing_from(second.version_vector()))
    first.receive(second.missing_from(first.version_vector()))


def test_a_new_trip_has_no_values() -> None:
    replica, _ = make_replicas()

    assert replica.trip() == Trip(name=None, start_date=None, destination=None, days=(), ideas=())
    assert replica.version_vector() == {}


def test_a_local_change_shows_at_once_and_returns_its_operation() -> None:
    replica, _ = make_replicas()

    operation = replica.set_trip_field("name", "Japan", now_ms=1000)

    assert replica.trip().name == "Japan"
    assert operation == Operation(
        id=OperationId("a", 1),
        timestamp=Timestamp(1000, 0),
        author=ALICE,
        change=SetTripField("name", "Japan"),
    )


def test_sequence_numbers_have_no_gaps_when_the_clock_jumps() -> None:
    replica, _ = make_replicas()

    operations = [replica.set_trip_field("name", "Japan", now_ms=now) for now in (5, 9000, 3)]

    assert [operation.id.seq for operation in operations] == [1, 2, 3]
    assert replica.version_vector() == {"a": 3}


def test_a_refused_change_uses_no_sequence_number() -> None:
    replica, _ = make_replicas()

    with pytest.raises(InvalidOperationError):
        replica.set_trip_field("start_date", "next week", now_ms=1)

    assert replica.version_vector() == {}
    assert replica.set_trip_field("name", "Japan", now_ms=1).id.seq == 1


def test_changes_to_different_fields_all_survive() -> None:
    a, b = make_replicas()
    a.set_trip_field("name", "Japan", now_ms=1)
    a.set_trip_field("start_date", "2026-04-03", now_ms=2)
    b.set_trip_field("destination", "Kyoto", now_ms=1)

    exchange(a, b)

    assert a.trip() == b.trip() == Trip("Japan", "2026-04-03", "Kyoto", days=(), ideas=())


def test_the_later_timestamp_wins() -> None:
    a, b = make_replicas()
    a.set_trip_field("name", "later", now_ms=2000)
    b.set_trip_field("name", "earlier", now_ms=1000)

    exchange(a, b)

    assert a.trip().name == b.trip().name == "later"


def test_a_late_offline_change_beats_earlier_ones_from_a_busy_replica() -> None:
    busy, offline = make_replicas()
    for number in range(50):
        busy.set_trip_field("name", f"busy {number}", now_ms=1000)
    offline.set_trip_field("name", "offline", now_ms=1001)

    exchange(busy, offline)

    assert busy.trip().name == offline.trip().name == "offline"


def test_equal_timestamps_are_won_by_the_higher_replica_id() -> None:
    a, b = make_replicas()
    b.set_trip_field("name", "from b", now_ms=1000)
    a.set_trip_field("name", "from a", now_ms=1000)

    exchange(a, b)

    assert a.trip().name == b.trip().name == "from b"


def test_a_change_made_after_seeing_another_beats_it_despite_a_slow_clock() -> None:
    a, b = make_replicas()
    b.receive([a.set_trip_field("name", "fast clock", now_ms=9_000_000)])

    b.set_trip_field("name", "slow clock", now_ms=1)
    exchange(a, b)

    assert a.trip().name == b.trip().name == "slow clock"


def test_a_change_beats_one_whose_counter_is_at_its_limit() -> None:
    _, b = make_replicas()
    limit = Timestamp(1000, 2**53 - 1)
    b.receive([Operation(OperationId("a", 1), limit, ALICE, SetTripField("name", "limit"))])

    b.set_trip_field("name", "after", now_ms=1000)

    assert b.trip().name == "after"


def test_an_operation_is_held_until_the_earlier_ones_of_its_replica_arrive() -> None:
    a, b = make_replicas()
    first = a.set_trip_field("name", "Japan", now_ms=1)
    second = a.set_trip_field("destination", "Kyoto", now_ms=2)
    third = a.set_trip_field("start_date", "2026-04-03", now_ms=3)

    b.receive([third, second])
    assert b.trip() == Trip(None, None, None, days=(), ideas=())
    assert b.version_vector() == {}
    assert b.missing_from({}) == []

    b.receive([first])
    assert b.trip() == a.trip()
    assert b.version_vector() == {"a": 3}


def test_a_gap_in_one_replica_does_not_hold_another() -> None:
    a, b = make_replicas()
    a.set_trip_field("name", "Japan", now_ms=1)
    held = a.set_trip_field("name", "Italy", now_ms=2)
    reader = Replica("c", ALICE)

    reader.receive([held, b.set_trip_field("destination", "Kyoto", now_ms=1)])

    assert reader.trip() == Trip(name=None, start_date=None, destination="Kyoto", days=(), ideas=())


def test_every_arrival_order_gives_the_same_trip() -> None:
    a, b = make_replicas()
    operations = [
        a.set_trip_field("name", "one", now_ms=1),
        a.set_trip_field("name", "two", now_ms=1),
        b.set_trip_field("name", "three", now_ms=1),
        b.set_trip_field("name", "four", now_ms=1),
    ]

    for order in permutations(operations):
        reader = Replica("c", ALICE)
        reader.receive(order)
        assert reader.trip().name == "four"


def test_duplicates_have_no_effect() -> None:
    a, b = make_replicas()
    first = a.set_trip_field("name", "Japan", now_ms=1)
    second = a.set_trip_field("name", "Italy", now_ms=2)

    b.receive([second, second, first, first, second])
    b.receive([first, second])

    assert b.trip() == a.trip()
    assert b.version_vector() == {"a": 2}
    assert b.missing_from({}) == [first, second]


def test_lists_only_what_another_version_vector_is_missing() -> None:
    a, b = make_replicas()
    a.set_trip_field("name", "Japan", now_ms=1)
    second = a.set_trip_field("name", "Italy", now_ms=2)
    from_b = b.set_trip_field("destination", "Rome", now_ms=1)
    a.receive([from_b])

    assert a.missing_from({"a": 1}) == [second, from_b]
    assert a.missing_from({"a": 2, "b": 1}) == []
    assert a.missing_from({"a": 9, "b": 9, "c": 9}) == []


def test_changing_the_returned_version_vector_leaves_the_replica_alone() -> None:
    replica, _ = make_replicas()
    replica.set_trip_field("name", "Japan", now_ms=1)

    replica.version_vector()["a"] = 7

    assert replica.version_vector() == {"a": 1}


def test_a_reopened_replica_continues_its_sequence_and_clock() -> None:
    before, _ = make_replicas()
    before.set_trip_field("name", "Japan", now_ms=5000)
    reopened = Replica("a", ALICE)
    reopened.receive(before.missing_from({}))

    operation = reopened.set_trip_field("name", "Italy", now_ms=1)

    assert operation.id == OperationId("a", 2)
    assert reopened.trip().name == "Italy"


@pytest.mark.parametrize(("replica_id", "author"), [("A", ALICE), ("", ALICE), ("a", "Alice")])
def test_refuses_ids_that_are_not_lowercase_hexadecimal(replica_id: str, author: str) -> None:
    with pytest.raises(ValueError, match="hexadecimal"):
        Replica(replica_id, author)
