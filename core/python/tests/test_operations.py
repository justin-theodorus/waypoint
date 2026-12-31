import json
from typing import Any

import pytest
from waypoint_core import (
    FORMAT_VERSION,
    AddDay,
    AddStop,
    Change,
    DeleteDay,
    DeleteStop,
    InvalidOperationError,
    Location,
    MoveDay,
    MoveStop,
    Operation,
    OperationId,
    Place,
    RestoreDay,
    RestoreStop,
    SetStopField,
    SetStopLocation,
    SetTripField,
    SetVote,
    StopField,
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

DAY = OperationId("b2", 7)
STOP = OperationId("c3", 1)
STOP_TEXT = '"stop":{"replica_id":"c3","seq":1}'
CHANGES: list[tuple[Change, str]] = [
    (
        AddDay(Place(None, "right")),
        '{"type":"add_day","place":{"parent":null,"side":"right"}}',
    ),
    (
        MoveDay(DAY, Place(OperationId("a1", 2), "left")),
        '{"type":"move_day","day":{"replica_id":"b2","seq":7},'
        '"place":{"parent":{"replica_id":"a1","seq":2},"side":"left"}}',
    ),
    (DeleteDay(DAY), '{"type":"delete_day","day":{"replica_id":"b2","seq":7}}'),
    (RestoreDay(DAY), '{"type":"restore_day","day":{"replica_id":"b2","seq":7}}'),
    (
        AddStop(DAY, Place(OperationId("a1", 2), "left")),
        '{"type":"add_stop","day":{"replica_id":"b2","seq":7},'
        '"place":{"parent":{"replica_id":"a1","seq":2},"side":"left"}}',
    ),
    (
        MoveStop(STOP, None, Place(None, "right")),
        f'{{"type":"move_stop",{STOP_TEXT},"day":null,"place":{{"parent":null,"side":"right"}}}}',
    ),
    (
        SetStopField(STOP, "time", "09:30"),
        f'{{"type":"set_stop_field",{STOP_TEXT},"field":"time","value":"09:30"}}',
    ),
    (
        SetStopField(STOP, "notes", None),
        f'{{"type":"set_stop_field",{STOP_TEXT},"field":"notes","value":null}}',
    ),
    (
        SetStopLocation(STOP, Location(latitude_e6=35_011_600, longitude_e6=-135_768_100)),
        f'{{"type":"set_stop_location",{STOP_TEXT},'
        '"location":{"latitude_e6":35011600,"longitude_e6":-135768100}}',
    ),
    (
        SetStopLocation(STOP, None),
        f'{{"type":"set_stop_location",{STOP_TEXT},"location":null}}',
    ),
    (SetVote(STOP, True), f'{{"type":"set_vote",{STOP_TEXT},"value":true}}'),
    (SetVote(STOP, None), f'{{"type":"set_vote",{STOP_TEXT},"value":null}}'),
    (DeleteStop(STOP), f'{{"type":"delete_stop",{STOP_TEXT}}}'),
    (RestoreStop(STOP), f'{{"type":"restore_stop",{STOP_TEXT}}}'),
]

STOP_JSON = {"replica_id": "c3", "seq": 1}
SET_NAME = {"type": "set_stop_field", "stop": STOP_JSON, "field": "name", "value": "Ramen"}
SET_LOCATION = {"type": "set_stop_location", "stop": STOP_JSON, "location": None}


def valid_json() -> dict[str, Any]:
    parsed: dict[str, Any] = json.loads(OPERATION_TEXT)
    return parsed


def test_writes_the_documented_json() -> None:
    text = json.dumps(operation_to_json(OPERATION), ensure_ascii=False, separators=(",", ":"))

    assert text == OPERATION_TEXT


def test_reads_back_the_operation_it_wrote() -> None:
    assert operation_from_json(valid_json()) == OPERATION


@pytest.mark.parametrize(("change", "text"), CHANGES)
def test_writes_and_reads_the_documented_json_of_a_change(change: Change, text: str) -> None:
    operation = Operation(OPERATION.id, OPERATION.timestamp, OPERATION.author, change)

    value = operation_to_json(operation)

    assert json.dumps(value["change"], separators=(",", ":")) == text
    assert operation_from_json(json.loads(json.dumps(value))) == operation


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
        {"change": {"field": "name", "value": "Japan"}},
        {"change": {"type": ["add_day"], "place": {"parent": None, "side": "right"}}},
        {"change": {"type": "add_day"}},
        {"change": {"type": "add_day", "place": None}},
        {"change": {"type": "add_day", "place": {"parent": None}}},
        {"change": {"type": "add_day", "place": {"parent": None, "side": "middle"}}},
        {"change": {"type": "add_day", "place": {"parent": None, "side": ["right"]}}},
        # Nothing comes before the start of the list.
        {"change": {"type": "add_day", "place": {"parent": None, "side": "left"}}},
        {"change": {"type": "add_day", "place": {"parent": "b2", "side": "right"}}},
        {"change": {"type": "delete_day", "day": None}},
        {"change": {"type": "delete_day", "day": {"replica_id": "B2", "seq": 7}}},
        {"change": {"type": "restore_day", "day": {"replica_id": "b2", "seq": 0}}},
        {"change": {"type": "delete_day", "day": {"replica_id": "b2", "seq": 7}, "extra": 1}},
        # An operation cannot refer to itself or to a later one of its own replica.
        {"change": {"type": "delete_day", "day": {"replica_id": "a1", "seq": 3}}},
        {
            "change": {
                "type": "add_day",
                "place": {"parent": {"replica_id": "a1", "seq": 4}, "side": "right"},
            }
        },
        {"change": {"type": "add_stop", "place": {"parent": None, "side": "right"}}},
        {"change": {"type": "add_stop", "day": "b2", "place": {"parent": None, "side": "right"}}},
        {"change": {"type": "add_stop", "day": None, "place": None}},
        {"change": {"type": "move_stop", "day": None, "place": {"parent": None, "side": "right"}}},
        {"change": {"type": "delete_stop", "stop": None}},
        {"change": {"type": "restore_stop", "stop": {"replica_id": "a1", "seq": 3}}},
        {"change": {**SET_NAME, "stop": None}},
        {"change": {**SET_NAME, "field": "location"}},
        {"change": {**SET_NAME, "field": ["name"]}},
        {"change": {**SET_NAME, "value": 7}},
        {"change": {**SET_NAME, "value": "a\0b"}},
        {"change": {**SET_NAME, "extra": 1}},
        {"change": {**SET_LOCATION, "location": "Kyoto"}},
        {"change": {**SET_LOCATION, "location": {"latitude_e6": 0}}},
        {"change": {**SET_LOCATION, "location": {"latitude_e6": 0.5, "longitude_e6": 0}}},
        {"change": {**SET_LOCATION, "location": {"latitude_e6": 90_000_001, "longitude_e6": 0}}},
        {"change": {**SET_LOCATION, "location": {"latitude_e6": 0, "longitude_e6": -180_000_001}}},
        {"change": {"type": "set_vote", "stop": STOP_JSON}},
        {"change": {"type": "set_vote", "stop": None, "value": True}},
        {"change": {"type": "set_vote", "stop": STOP_JSON, "value": 1}},
        {"change": {"type": "set_vote", "stop": STOP_JSON, "value": "yes"}},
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


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("name", ""),
        ("notes", "Book ahead\nCash only"),
        ("time", "00:00"),
        ("time", "23:59"),
        ("link", "https://example.com/a b?c=ü"),
        ("link", "http://example.com"),
    ],
)
def test_accepts_a_stop_field(field: StopField, value: str) -> None:
    assert SetStopField(STOP, field, value).value == value


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("time", ""),
        ("time", "24:00"),
        ("time", "9:30"),
        ("time", "09:60"),
        ("time", "09:30:00"),
        ("time", "09:30\n"),
        # Digits in another script.
        ("time", "٠٩:٣٠"),
        ("link", ""),
        ("link", "example.com"),
        # The board turns links into something people click.
        ("link", "javascript:alert(1)"),
        ("link", " https://example.com"),
    ],
)
def test_refuses_a_time_or_link_written_another_way(field: StopField, value: str) -> None:
    with pytest.raises(InvalidOperationError):
        SetStopField(STOP, field, value)


@pytest.mark.parametrize("sign", [1, -1])
def test_accepts_a_location_at_the_edge_of_the_world(sign: int) -> None:
    location = Location(latitude_e6=sign * 90_000_000, longitude_e6=sign * 180_000_000)

    assert SetStopLocation(STOP, location).location == location
