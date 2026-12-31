"""The test vectors shared with the TypeScript core. core/vectors/README.md describes them."""

import json
from pathlib import Path
from typing import Any

import pytest
from waypoint_core import (
    InvalidOperationError,
    OperationId,
    Replica,
    Trip,
    operation_from_json,
    operation_to_json,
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


def trip_to_json(trip: Trip) -> dict[str, object]:
    # The vectors have no stops until the TypeScript core does.
    assert not trip.ideas
    assert not any(day.stops for day in trip.days)
    return {
        "name": trip.name,
        "start_date": trip.start_date,
        "destination": trip.destination,
        "days": [{"id": id_to_json(day.id), "date": day.date} for day in trip.days],
    }


TRIPS = {path.stem: read_vectors(f"trips/{path.name}") for path in (VECTORS / "trips").iterdir()}
REFUSED = read_vectors("refused-operations.json")

every_trip = pytest.mark.parametrize("vector", TRIPS.values(), ids=TRIPS.keys())


@every_trip
def test_each_step_gives_the_expected_trip(vector: dict[str, Any]) -> None:
    replica = Replica(READER_ID, "f00d")

    for step in vector["steps"]:
        replica.receive(map(operation_from_json, step["receive"]))
        assert trip_to_json(replica.trip()) == step["trip"]
        assert replica.version_vector() == step["version_vector"]


@every_trip
def test_reverse_order_with_duplicates_gives_the_same_trip(vector: dict[str, Any]) -> None:
    replica = Replica(READER_ID, "f00d")
    operations = [value for step in vector["steps"] for value in step["receive"]]

    replica.receive(operation_from_json(value) for value in reversed(operations) for _ in range(2))

    last = vector["steps"][-1]
    assert trip_to_json(replica.trip()) == last["trip"]
    assert replica.version_vector() == last["version_vector"]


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
