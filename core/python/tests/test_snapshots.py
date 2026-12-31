import json
from dataclasses import replace
from typing import Any

import pytest
from waypoint_core import (
    FORMAT_VERSION,
    InvalidOperationError,
    Location,
    MoveDay,
    Operation,
    OperationId,
    Place,
    Replica,
    SetTripField,
    SetVote,
    Snapshot,
    Timestamp,
    snapshot_from_json,
    snapshot_to_json,
)

ALICE = "a11ce0"
BOB = "b0b000"
KYOTO = Location(latitude_e6=35_011_600, longitude_e6=135_768_100)

SNAPSHOT_TEXT = (
    '{"format_version":1,"version_vector":{"a":2},'
    '"latest_timestamp":{"wall_ms":7,"counter":0},"operations":['
    '{"format_version":1,"id":{"replica_id":"a","seq":2},'
    '"timestamp":{"wall_ms":7,"counter":0},"author":"a11ce0",'
    '"change":{"type":"set_trip_field","field":"name","value":"Kyōto"}}]}'
)


def copy(snapshot: Snapshot) -> Snapshot:
    """The snapshot after a trip through storage or the network."""
    return snapshot_from_json(json.loads(json.dumps(snapshot_to_json(snapshot))))


def make_busy_trip() -> tuple[Replica, dict[str, OperationId]]:
    """A trip in which everything has been changed, moved, deleted or voted on."""
    replica = Replica("a", ALICE)
    replica.set_trip_field("name", "Japan", now_ms=1)
    replica.set_trip_field("name", "Kyoto", now_ms=1)
    replica.set_trip_field("start_date", "2026-04-03", now_ms=1)
    monday = replica.add_day(after=None, now_ms=1).id
    tuesday = replica.add_day(after=monday, now_ms=1).id
    deleted_day = replica.add_day(after=tuesday, now_ms=1).id
    ramen = replica.add_stop(day=monday, after=None, now_ms=1).id
    temple = replica.add_stop(day=monday, after=ramen, now_ms=1).id
    garden = replica.add_stop(day=deleted_day, after=None, now_ms=1).id
    deleted_stop = replica.add_stop(day=None, after=None, now_ms=1).id
    replica.set_stop_field(ramen, "name", "Ramen", now_ms=1)
    replica.set_stop_field(ramen, "time", "19:30", now_ms=1)
    replica.set_stop_field(ramen, "time", None, now_ms=1)
    replica.set_stop_field(deleted_stop, "name", "Museum", now_ms=1)
    replica.set_stop_location(temple, KYOTO, now_ms=1)
    replica.set_vote(ramen, True, now_ms=1)
    replica.set_vote(temple, False, now_ms=1)
    replica.move_stop(ramen, day=tuesday, after=None, now_ms=1)
    replica.move_day(tuesday, after=None, now_ms=1)
    replica.delete_stop(deleted_stop, now_ms=1)
    replica.delete_day(deleted_day, now_ms=1)
    # In the list of the deleted day, but part of Ideas.
    in_ideas = replica.add_stop(day=None, after=garden, now_ms=1).id
    return replica, {
        "monday": monday,
        "deleted_day": deleted_day,
        "ramen": ramen,
        "temple": temple,
        "deleted_stop": deleted_stop,
        "in_ideas": in_ideas,
    }


def test_a_replica_loaded_from_a_snapshot_reads_the_same_trip() -> None:
    original, _ = make_busy_trip()

    loaded = Replica("b", BOB, copy(original.snapshot()))

    assert loaded.trip() == original.trip()
    assert loaded.version_vector() == original.version_vector()


def test_a_snapshot_records_the_version_vector_it_covers() -> None:
    a, b = Replica("a", ALICE), Replica("b", BOB)
    a.set_trip_field("name", "Japan", now_ms=1)
    a.set_trip_field("name", "Kyoto", now_ms=1)
    b.receive(a.missing_from({}))
    b.set_trip_field("destination", "Kyoto", now_ms=1)

    snapshot = b.snapshot()
    b.set_trip_field("name", "later", now_ms=1)

    assert snapshot.version_vector == {"a": 2, "b": 1}


def test_an_empty_trip_has_a_snapshot() -> None:
    loaded = Replica("b", BOB, copy(Replica("a", ALICE).snapshot()))

    assert loaded.trip() == Replica("c", BOB).trip()
    assert loaded.version_vector() == {}


def test_a_loaded_replica_merges_later_operations_in_the_same_way() -> None:
    original, ids = make_busy_trip()
    loaded = Replica("c", BOB, copy(original.snapshot()))
    member = Replica("d", ALICE)
    member.receive(original.missing_from({}))
    # This one has not seen most of the trip, so some of its changes win and some lose.
    other = Replica("b", BOB)
    other.receive(original.missing_from({})[:11])
    later = [
        other.set_trip_field("name", "Osaka", now_ms=0),
        other.set_trip_field("start_date", "2027-01-01", now_ms=9000),
        other.set_stop_field(ids["ramen"], "name", "Sushi", now_ms=0),
        other.move_stop(ids["ramen"], day=ids["monday"], after=ids["temple"], now_ms=0),
        other.add_stop(day=ids["deleted_day"], after=None, now_ms=0),
        other.set_vote(ids["ramen"], False, now_ms=0),
        member.restore_day(ids["deleted_day"], now_ms=1),
        member.restore_stop(ids["deleted_stop"], now_ms=1),
        member.add_stop(day=None, after=ids["in_ideas"], now_ms=1),
    ]

    for operation in later:
        original.receive([operation])
        loaded.receive([operation])
        assert loaded.trip() == original.trip()
    assert loaded.version_vector() == original.version_vector()


def test_a_superseded_value_does_not_come_back_after_loading() -> None:
    a, b = Replica("a", ALICE), Replica("b", BOB)
    earlier = b.set_trip_field("name", "earlier", now_ms=1000)
    a.set_trip_field("name", "later", now_ms=2000)
    loaded = Replica("c", BOB, copy(a.snapshot()))

    loaded.receive([earlier])

    assert loaded.trip().name == "later"


def test_a_snapshot_leaves_out_superseded_operations() -> None:
    replica = Replica("a", ALICE)
    stop = replica.add_stop(day=None, after=None, now_ms=1)
    for _ in range(50):
        replica.set_trip_field("name", "Japan", now_ms=1)
        replica.set_stop_field(stop.id, "name", "Ramen", now_ms=1)
        replica.set_vote(stop.id, True, now_ms=1)

    assert len(replica.snapshot().operations) == 4


def test_a_reopened_replica_continues_its_sequence_and_clock() -> None:
    before, _ = make_busy_trip()
    before.set_trip_field("name", "fast clock", now_ms=5000)
    last = before.version_vector()["a"]
    reopened = Replica("a", ALICE, copy(before.snapshot()))

    operation = reopened.set_trip_field("name", "slow clock", now_ms=1)

    assert operation.id == OperationId("a", last + 1)
    assert operation.timestamp == Timestamp(5000, 1)
    assert reopened.trip().name == "slow clock"


def test_operations_that_the_snapshot_covers_have_no_effect() -> None:
    original, _ = make_busy_trip()
    loaded = Replica("b", BOB, copy(original.snapshot()))

    loaded.receive(original.missing_from({}))

    assert loaded.trip() == original.trip()
    assert loaded.missing_from(original.version_vector()) == []


def test_a_loaded_replica_can_be_saved_again() -> None:
    original, ids = make_busy_trip()
    loaded = Replica("b", BOB, copy(original.snapshot()))
    original.receive([loaded.set_vote(ids["ramen"], False, now_ms=1)])
    original.receive([loaded.set_trip_field("name", "Osaka", now_ms=1)])

    again = copy(loaded.snapshot())

    assert again == original.snapshot()
    assert Replica("c", BOB, again).trip() == original.trip()


def test_held_operations_are_not_in_a_snapshot() -> None:
    a, b = Replica("a", ALICE), Replica("b", BOB)
    first = a.set_trip_field("name", "Japan", now_ms=1)
    second = a.set_trip_field("name", "Kyoto", now_ms=2)
    b.receive([second])

    loaded = Replica("c", BOB, copy(b.snapshot()))
    assert loaded.version_vector() == {}

    loaded.receive([first])
    assert loaded.trip().name == "Japan"
    loaded.receive([second])
    assert loaded.trip().name == "Kyoto"


def test_a_loaded_replica_lists_only_operations_after_its_snapshot() -> None:
    a, b = Replica("a", ALICE), Replica("b", BOB)
    a.set_trip_field("name", "Japan", now_ms=1)
    b.receive(a.missing_from({}))
    loaded = Replica("c", BOB, copy(b.snapshot()))
    later = [a.set_trip_field("name", "Kyoto", now_ms=2)]
    loaded.receive(later)
    later.append(loaded.set_trip_field("destination", "Kyoto", now_ms=3))

    assert loaded.missing_from({"a": 1}) == later
    assert loaded.missing_from({"a": 2, "b": 4}) == later[1:]
    # Listing only the later ones would hide that the first one is missing.
    for vector in ({}, {"b": 4, "c": 1}):
        with pytest.raises(ValueError, match="before the snapshot"):
            loaded.missing_from(vector)


def test_a_snapshot_and_the_replica_loaded_from_it_change_separately() -> None:
    a = Replica("a", ALICE)
    a.set_trip_field("name", "Japan", now_ms=1)
    snapshot = a.snapshot()
    loaded = Replica("b", BOB, snapshot)

    loaded.set_trip_field("name", "Kyoto", now_ms=1)

    assert snapshot.version_vector == {"a": 1}
    assert Replica("c", BOB, snapshot).trip().name == "Japan"

    changed = {"a": 1}
    loaded = Replica("d", BOB, replace(snapshot, version_vector=changed))
    changed["f"] = 9
    assert loaded.missing_from({"a": 1}) == []


def test_writes_and_reads_the_documented_json() -> None:
    replica = Replica("a", ALICE)
    replica.set_trip_field("name", "Japan", now_ms=3)
    replica.set_trip_field("name", "Kyōto", now_ms=7)

    value = snapshot_to_json(replica.snapshot())

    assert json.dumps(value, ensure_ascii=False, separators=(",", ":")) == SNAPSHOT_TEXT
    assert snapshot_from_json(json.loads(SNAPSHOT_TEXT)) == replica.snapshot()


def test_the_json_does_not_depend_on_the_order_in_which_replicas_were_heard() -> None:
    from_a = Replica("a", ALICE).set_trip_field("name", "Japan", now_ms=1)
    from_b = Replica("b", BOB).set_trip_field("name", "Kyoto", now_ms=2)
    first, second = Replica("c", BOB), Replica("d", BOB)

    first.receive([from_a, from_b])
    second.receive([from_b, from_a])

    assert json.dumps(snapshot_to_json(first.snapshot())) == json.dumps(
        snapshot_to_json(second.snapshot())
    )


# core/vectors has the rest. JavaScript cannot tell these from integers.
@pytest.mark.parametrize(
    "replacement",
    [
        {"version_vector": {"a": 2.0}},
        {"latest_timestamp": {"wall_ms": 7.0, "counter": 0}},
    ],
)
def test_refuses_an_integer_written_as_a_float(replacement: dict[str, object]) -> None:
    value: dict[str, Any] = json.loads(SNAPSHOT_TEXT)

    with pytest.raises(InvalidOperationError):
        snapshot_from_json({**value, **replacement})


@pytest.mark.parametrize("value", [None, [], "text", {}, {"format_version": 1}])
def test_refuses_json_that_is_not_a_snapshot(value: object) -> None:
    with pytest.raises(InvalidOperationError):
        snapshot_from_json(value)


def test_refuses_a_snapshot_in_an_order_that_cannot_be_applied() -> None:
    replica = Replica("a", ALICE)
    day = replica.add_day(after=None, now_ms=1).id
    replica.add_stop(day=day, after=None, now_ms=1)
    snapshot = replica.snapshot()

    with pytest.raises(InvalidOperationError, match="order"):
        replace(snapshot, operations=snapshot.operations[::-1])


def test_the_clock_remembers_an_operation_that_had_no_effect() -> None:
    original = Replica("a", ALICE)
    name = original.set_trip_field("name", "Japan", now_ms=1)
    place = Place(None, "right")
    original.receive(
        [Operation(OperationId("e", 1), Timestamp(9000, 0), BOB, MoveDay(name.id, place))]
    )

    reopened = Replica("a", ALICE, copy(original.snapshot()))

    assert reopened.set_trip_field("name", "Kyoto", now_ms=2).timestamp == Timestamp(9000, 1)


def test_says_a_snapshot_is_too_new_whatever_its_shape() -> None:
    with pytest.raises(InvalidOperationError, match="too new"):
        snapshot_from_json({"format_version": FORMAT_VERSION + 1, "something": "else"})


def test_operations_that_refer_to_the_wrong_kind_have_no_effect_after_loading() -> None:
    original, ids = make_busy_trip()
    wrong = Operation(OperationId("e", 1), Timestamp(9000, 0), BOB, SetVote(ids["monday"], True))
    name = Operation(OperationId("e", 2), Timestamp(0, 0), BOB, SetTripField("name", "loses"))
    original.receive([wrong, name])

    loaded = Replica("b", BOB, copy(original.snapshot()))
    # The snapshot left out the operation that this one refers to.
    vote = Operation(OperationId("e", 3), Timestamp(9000, 1), BOB, SetVote(name.id, True))
    original.receive([vote])
    loaded.receive([vote])

    assert loaded.trip() == original.trip()
    assert loaded.version_vector() == original.version_vector()


def test_two_snapshots_combine_when_neither_covers_the_other() -> None:
    a, b = Replica("a", ALICE), Replica("b", BOB)
    stop = a.add_stop(day=None, after=None, now_ms=1)
    b.receive([stop])
    a.set_stop_field(stop.id, "name", "Ramen", now_ms=2)
    b.set_stop_field(stop.id, "name", "Sushi", now_ms=3)
    b.add_stop(day=None, after=stop.id, now_ms=4)

    combined = Replica.combine_snapshots(copy(a.snapshot()), copy(b.snapshot()))

    assert combined.version_vector == {"a": 2, "b": 2}
    a.receive(b.missing_from({"a": 1}))
    assert Replica("c", BOB, copy(combined)).trip() == a.trip()
    # Without the name that lost.
    assert set(combined.operations) == set(a.snapshot().operations)
