"""The checks of the chaos tests find what they are there for."""

from dataclasses import replace

import pytest
from waypoint_core import Operation, OperationId, Replica, operation_from_json, operation_to_json

from ..chaos.checks import MemberRecord, StoredOperations, find_problems

CREATOR, ADA, GRACE = ("c" * 32, "a" * 32, "b" * 32)


@pytest.fixture
def existing() -> StoredOperations:
    creator = Replica(CREATOR, CREATOR)
    return _stored(creator.set_trip_field("name", "Lisbon", now_ms=1))


@pytest.fixture
def made() -> list[Operation]:
    ada = Replica(ADA, ADA)
    return [ada.add_day(after=None, now_ms=2), ada.add_stop(day=None, after=None, now_ms=3)]


def test_finds_nothing_when_all_is_well(existing: StoredOperations, made: list[Operation]) -> None:
    stored = {**existing, **_stored(*made)}
    everyone = [_record("Ada", stored, made), _record("Grace", stored, [])]
    assert find_problems(existing, stored, everyone, _read(stored).trip()) == []


def test_finds_an_acknowledged_operation_that_is_not_stored(
    existing: StoredOperations, made: list[Operation]
) -> None:
    stored = {**existing, **_stored(made[0])}
    record = _record("Ada", stored, made)
    assert find_problems(existing, stored, [record], record.trip) == [
        f"Ada: acknowledged but not in Postgres: {ADA}:2"
    ]


def test_finds_an_operation_that_was_never_acknowledged(
    existing: StoredOperations, made: list[Operation]
) -> None:
    stored = {**existing, **_stored(*made)}
    record = replace(_record("Ada", stored, made), acknowledged=made[:1])
    assert find_problems(existing, stored, [record], record.trip) == [
        f"Ada: never acknowledged: {ADA}:2"
    ]


def test_finds_an_operation_that_was_changed(
    existing: StoredOperations, made: list[Operation]
) -> None:
    changed = replace(made[1], timestamp=replace(made[1].timestamp, counter=9))
    stored = {**existing, **_stored(made[0], changed)}
    record = _record("Ada", stored, made)
    assert find_problems(existing, stored, [record], record.trip) == [
        f"Ada: stored differently than made: {ADA}:2"
    ]


def test_finds_operations_that_nobody_made_and_those_that_are_gone(
    existing: StoredOperations, made: list[Operation]
) -> None:
    stored = _stored(*made)
    record = _record("Ada", stored, [])
    assert find_problems(existing, stored, [record], record.trip) == [
        f"in Postgres, but nobody made them: {ADA}:1, {ADA}:2",
        f"in Postgres before, but no longer: {CREATOR}:1",
    ]


def test_finds_replicas_that_read_another_trip(
    existing: StoredOperations, made: list[Operation]
) -> None:
    stored = {**existing, **_stored(*made)}
    behind = replace(_record("Grace", stored, []), trip=_read(existing).trip())
    [problem] = find_problems(existing, stored, [behind, *_ada(stored, made)], _read(stored).trip())
    assert problem.startswith("Grace: reads another trip")
    [problem] = find_problems(existing, stored, _ada(stored, made), behind.trip)
    assert problem.startswith("a new replica reads another trip")
    [problem] = find_problems(existing, stored, _ada(stored, made), None)
    assert problem == "a new replica could not join"


def _ada(stored: StoredOperations, made: list[Operation]) -> list[MemberRecord]:
    return [_record("Ada", stored, made)]


def _record(name: str, stored: StoredOperations, made: list[Operation]) -> MemberRecord:
    return MemberRecord(name, made=made, acknowledged=made, trip=_read(stored).trip())


def _read(stored: StoredOperations) -> Replica:
    replica = Replica(GRACE, GRACE)
    replica.receive(map(operation_from_json, stored.values()))
    return replica


def _stored(*operations: Operation) -> dict[OperationId, dict[str, object]]:
    return {each.id: operation_to_json(each) for each in operations}
