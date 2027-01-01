"""The test vectors shared with the TypeScript core. core/vectors/README.md describes them."""

import json
from pathlib import Path
from typing import Any, get_args

import pytest
from waypoint_core import (
    FORMAT_VERSION,
    Change,
    Day,
    Deleted,
    EqualSplit,
    Expense,
    InvalidOperationError,
    OperationId,
    Replica,
    Revision,
    Stop,
    Traveller,
    Trip,
    operation_from_json,
    operation_to_json,
    snapshot_from_json,
    snapshot_to_json,
)

VECTORS = Path(__file__).parents[2] / "vectors"
# No vector has operations from this replica.
READER_ID = "f"


def read_vectors(name: str) -> dict[str, Any]:
    value: dict[str, Any] = json.loads((VECTORS / name).read_text(encoding="utf-8"))
    return value


def write_text(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def id_to_json(operation_id: OperationId) -> dict[str, object]:
    return {"replica_id": operation_id.replica_id, "seq": operation_id.seq}


def stop_to_json(stop: Stop) -> dict[str, object]:
    location = stop.location
    return {
        "id": id_to_json(stop.id),
        "name": stop.name,
        "time": stop.time,
        "notes": stop.notes,
        "link": stop.link,
        "location": location
        and {"latitude_e6": location.latitude_e6, "longitude_e6": location.longitude_e6},
        "yes_votes": list(stop.yes_votes),
        "no_votes": list(stop.no_votes),
    }


def traveller_to_json(traveller: Traveller) -> dict[str, object]:
    return {
        "id": id_to_json(traveller.id),
        "name": traveller.name,
        "member": traveller.member,
    }


def revision_to_json(revision: Revision) -> dict[str, object]:
    split: dict[str, object]
    if isinstance(revision.split, EqualSplit):
        split = {"type": "equal", "travellers": list(map(id_to_json, revision.split.travellers))}
    else:
        shares = [
            {"traveller": id_to_json(share.traveller), "amount": share.amount}
            for share in revision.split.shares
        ]
        split = {"type": "exact", "shares": shares}
    return {
        "description": revision.description,
        "amount": revision.amount,
        "currency": revision.currency,
        "payer": id_to_json(revision.payer),
        "split": split,
    }


def day_to_json(day: Day) -> dict[str, object]:
    return {
        "id": id_to_json(day.id),
        "date": day.date,
        "stops": list(map(stop_to_json, day.stops)),
    }


def expense_to_json(expense: Expense) -> dict[str, object]:
    return {
        "id": id_to_json(expense.id),
        "revision": revision_to_json(expense.revision),
        "is_repayment": expense.revision.is_repayment,
    }


def deleted_to_json(deleted: Deleted) -> dict[str, object]:
    """Only the kinds of which something is deleted."""
    kinds: dict[str, list[dict[str, object]]] = {
        "days": list(map(day_to_json, deleted.days)),
        "stops": list(map(stop_to_json, deleted.stops)),
        "travellers": list(map(traveller_to_json, deleted.travellers)),
        "expenses": list(map(expense_to_json, deleted.expenses)),
    }
    return {kind: found for kind, found in kinds.items() if found}


def trip_to_json(trip: Trip) -> dict[str, object]:
    return {
        "name": trip.name,
        "start_date": trip.start_date,
        "destination": trip.destination,
        "days": list(map(day_to_json, trip.days)),
        "ideas": list(map(stop_to_json, trip.ideas)),
        "travellers": list(map(traveller_to_json, trip.travellers)),
        "removed_travellers": list(map(traveller_to_json, trip.removed_travellers)),
        "expenses": list(map(expense_to_json, trip.expenses)),
        "balances": [
            {
                "currency": balance.currency,
                "traveller": id_to_json(balance.traveller),
                "amount": balance.amount,
            }
            for balance in trip.balances
        ],
    }


def make_reader(vector: dict[str, Any]) -> Replica:
    if "start_from" not in vector:
        return Replica(READER_ID, "f00d")
    return Replica(READER_ID, "f00d", snapshot_from_json(vector["start_from"]))


def in_any_order(snapshot: dict[str, Any]) -> dict[str, Any]:
    """The snapshot without the order of its operations, which depends on when they arrived."""
    return {**snapshot, "operations": sorted(map(write_text, snapshot["operations"]))}


def read_directory(name: str) -> dict[str, dict[str, Any]]:
    return {path.stem: read_vectors(f"{name}/{path.name}") for path in (VECTORS / name).iterdir()}


FORMATS = read_directory("formats")
TRIPS = {
    **read_directory("trips"),
    **{f"format-{version}": vector for version, vector in FORMATS.items()},
}
REFUSED = read_vectors("refused-operations.json")
REFUSED_SNAPSHOTS = read_vectors("refused-snapshots.json")

every_trip = pytest.mark.parametrize("vector", TRIPS.values(), ids=TRIPS.keys())


@every_trip
def test_each_step_gives_the_expected_trip(vector: dict[str, Any]) -> None:
    replica = make_reader(vector)

    for step in vector["steps"]:
        replica.receive(map(operation_from_json, step["receive"]))
        assert trip_to_json(replica.trip()) == step["trip"]
        assert deleted_to_json(replica.deleted()) == step.get("deleted", {})
        assert replica.version_vector() == step["version_vector"]
        snapshot = snapshot_to_json(replica.snapshot())
        if "snapshot" in step:
            assert snapshot == step["snapshot"]
        loaded = Replica(READER_ID, "f00d", snapshot_from_json(snapshot))
        assert trip_to_json(loaded.trip()) == step["trip"]
        assert deleted_to_json(loaded.deleted()) == step.get("deleted", {})
        assert loaded.version_vector() == step["version_vector"]


@every_trip
def test_reverse_order_with_duplicates_gives_the_same_trip(vector: dict[str, Any]) -> None:
    replica = make_reader(vector)
    operations = [value for step in vector["steps"] for value in step["receive"]]

    replica.receive(operation_from_json(value) for value in reversed(operations) for _ in range(2))

    last = vector["steps"][-1]
    assert trip_to_json(replica.trip()) == last["trip"]
    assert deleted_to_json(replica.deleted()) == last.get("deleted", {})
    assert replica.version_vector() == last["version_vector"]
    if "snapshot" in last:
        snapshot = snapshot_to_json(replica.snapshot())
        assert in_any_order(snapshot) == in_any_order(last["snapshot"])


def test_every_format_is_kept() -> None:
    assert FORMATS.keys() == {str(version) for version in range(1, FORMAT_VERSION + 1)}
    newest = FORMATS[str(FORMAT_VERSION)]
    operations = [
        operation_from_json(value)
        for value in (*newest["start_from"]["operations"], *newest["steps"][0]["receive"])
    ]
    assert {operation.format_version for operation in operations} == {FORMAT_VERSION}
    assert {type(operation.change) for operation in operations} == {*get_args(Change.__value__)}


@pytest.mark.parametrize(
    "text",
    [
        pytest.param(vector["text"], id=vector["description"])
        for vector in read_vectors("operations.json")["operations"]
    ],
)
def test_writes_exactly_the_shared_text(text: str) -> None:
    assert write_text(operation_to_json(operation_from_json(json.loads(text)))) == text


def test_accepts_the_operation_that_refused_ones_are_made_from() -> None:
    assert operation_to_json(operation_from_json(REFUSED["operation"])) == REFUSED["operation"]


@pytest.mark.parametrize(
    "replace",
    [pytest.param(vector["replace"], id=vector["description"]) for vector in REFUSED["refused"]],
)
def test_refuses_what_the_other_language_refuses(replace: dict[str, object]) -> None:
    with pytest.raises(InvalidOperationError):
        operation_from_json({**REFUSED["operation"], **replace})


def test_accepts_the_snapshot_that_refused_ones_are_made_from() -> None:
    snapshot = REFUSED_SNAPSHOTS["snapshot"]

    assert snapshot_to_json(snapshot_from_json(snapshot)) == snapshot


@pytest.mark.parametrize(
    "replace",
    [
        pytest.param(vector["replace"], id=vector["description"])
        for vector in REFUSED_SNAPSHOTS["refused"]
    ],
)
def test_refuses_the_snapshots_that_the_other_language_refuses(replace: dict[str, object]) -> None:
    with pytest.raises(InvalidOperationError):
        snapshot_from_json({**REFUSED_SNAPSHOTS["snapshot"], **replace})


@pytest.mark.parametrize(
    "case",
    [
        pytest.param(case, id=case["description"])
        for case in read_vectors("restamped-operations.json")["cases"]
    ],
)
def test_corrects_the_timestamps_of_pending_operations(case: dict[str, Any]) -> None:
    replica = Replica(READER_ID, "f00d")
    replica.receive(map(operation_from_json, case["known"]))

    restamped = replica.restamp(
        map(operation_from_json, case["pending"]),
        server_ms=case["server_ms"],
        lead_ms=case["lead_ms"],
    )

    written = [operation_to_json(each) for each in restamped]
    assert [{"id": each["id"], "timestamp": each["timestamp"]} for each in written] == case[
        "restamped"
    ]
    # Nothing else about them changes.
    pending = {write_text(each["id"]): each for each in case["pending"]}
    for each in written:
        original = pending[write_text(each["id"])]
        assert each == {**original, "timestamp": each["timestamp"]}
