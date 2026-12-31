import json
from typing import Any

import pytest
from waypoint_core import (
    FORMAT_VERSION,
    InvalidOperationError,
    Operation,
    OperationId,
    SetTripField,
    Timestamp,
    operation_from_json,
    operation_to_json,
)

OPERATION = Operation(
    id=OperationId("a1", 3),
    timestamp=Timestamp(1_767_225_600_000, 2),
    author="c0ffee",
    change=SetTripField("name", "Kyōto\n2026"),
)

OPERATION_TEXT = (
    '{"format_version":1,"id":{"replica_id":"a1","seq":3},'
    '"timestamp":{"wall_ms":1767225600000,"counter":2},"author":"c0ffee",'
    '"change":{"type":"set_trip_field","field":"name","value":"Kyōto\\n2026"}}'
)


def valid_json() -> dict[str, Any]:
    parsed: dict[str, Any] = json.loads(OPERATION_TEXT)
    return parsed


def test_writes_the_documented_json() -> None:
    text = json.dumps(operation_to_json(OPERATION), ensure_ascii=False, separators=(",", ":"))

    assert text == OPERATION_TEXT


def test_reads_back_the_operation_it_wrote() -> None:
    assert operation_from_json(valid_json()) == OPERATION


@pytest.mark.parametrize("missing", list(json.loads(OPERATION_TEXT)))
def test_refuses_a_missing_key(missing: str) -> None:
    value = {key: item for key, item in valid_json().items() if key != missing}

    with pytest.raises(InvalidOperationError):
        operation_from_json(value)


@pytest.mark.parametrize(
    "replacement",
    [
        {"extra": 1},
        {"format_version": 0},
        {"format_version": FORMAT_VERSION + 1},
        {"format_version": True},
        {"id": "a1"},
        {"id": {"replica_id": "A1", "seq": 1}},
        {"id": {"replica_id": 1, "seq": 1}},
        {"id": {"replica_id": "a1", "seq": 0}},
        {"id": {"replica_id": "a1", "seq": 1.0}},
        {"timestamp": {"wall_ms": 1.5, "counter": 0}},
        {"timestamp": {"wall_ms": -1, "counter": 0}},
        {"timestamp": {"wall_ms": 0, "counter": 2**53}},
        {"author": "someone@example.com"},
        {"author": ""},
        {"change": {"type": "unknown", "field": "name", "value": "Japan"}},
        {"change": {"type": "set_trip_field", "field": "owner", "value": "Japan"}},
        {"change": {"type": "set_trip_field", "field": ["name"], "value": "Japan"}},
        {"change": {"type": "set_trip_field", "field": "name", "value": 7}},
        {"change": {"type": "set_trip_field", "field": "name", "value": None}},
        # Half of a surrogate pair cannot be written as UTF-8.
        {"change": {"type": "set_trip_field", "field": "name", "value": "\ud83d"}},
        # Postgres cannot store NUL in text.
        {"change": {"type": "set_trip_field", "field": "name", "value": "a\0b"}},
    ],
)
def test_refuses_a_malformed_value(replacement: dict[str, object]) -> None:
    with pytest.raises(InvalidOperationError):
        operation_from_json({**valid_json(), **replacement})


def test_says_an_operation_is_too_new_whatever_its_shape() -> None:
    with pytest.raises(InvalidOperationError, match="too new"):
        operation_from_json({"format_version": FORMAT_VERSION + 1, "something": "else"})


@pytest.mark.parametrize("value", [None, [], "text", 1])
def test_refuses_json_that_is_not_an_object(value: object) -> None:
    with pytest.raises(InvalidOperationError):
        operation_from_json(value)


@pytest.mark.parametrize("value", ["2026-04-03", "2028-02-29"])
def test_accepts_a_calendar_date(value: str) -> None:
    assert SetTripField("start_date", value).value == value


@pytest.mark.parametrize(
    "value", ["", "2026-02-30", "20260403", "2026-W14-5", "2026-4-3", "2026-04-03T00:00:00"]
)
def test_refuses_any_other_start_date(value: str) -> None:
    with pytest.raises(InvalidOperationError):
        SetTripField("start_date", value)
