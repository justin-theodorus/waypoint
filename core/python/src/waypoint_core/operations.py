import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal, get_args

from waypoint_core.ids import is_hex_id

FORMAT_VERSION = 1
# The largest integer that JavaScript holds exactly.
MAX_INTEGER = 2**53 - 1

type TripField = Literal["name", "start_date", "destination"]
type StopField = Literal["name", "time", "notes", "link"]
type Side = Literal["left", "right"]

_TRIP_FIELDS: tuple[TripField, ...] = get_args(TripField.__value__)
_STOP_FIELDS: tuple[StopField, ...] = get_args(StopField.__value__)
_SIDES: tuple[Side, ...] = get_args(Side.__value__)
# Postgres cannot store NUL in text, and half of a surrogate pair cannot be written as UTF-8.
_UNSTORABLE = re.compile(r"[\0\ud800-\udfff]")
_TIME = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")
# People click links, so nothing that a browser would run.
_LINK_STARTS = ("http://", "https://")


class InvalidOperationError(ValueError):
    """An operation that no replica may make or accept."""


@dataclass(frozen=True, order=True, slots=True)
class OperationId:
    """A replica ID and a sequence number that goes up by exactly one per operation (ADR 0002)."""

    replica_id: str
    seq: int

    def __post_init__(self) -> None:
        _require_hex_id("replica_id", self.replica_id)
        _require_integer("seq", self.seq, minimum=1)


@dataclass(frozen=True, order=True, slots=True)
class Timestamp:
    """A hybrid logical clock reading, used only to pick the winner of a field (ADR 0001)."""

    wall_ms: int
    counter: int

    def __post_init__(self) -> None:
        _require_integer("wall_ms", self.wall_ms, minimum=0)
        _require_integer("counter", self.counter, minimum=0)

    def next(self, now_ms: int) -> "Timestamp":
        """The timestamp of a change made at now_ms, always later than this one."""
        if now_ms > self.wall_ms:
            return Timestamp(now_ms, 0)
        if self.counter < MAX_INTEGER:
            return Timestamp(self.wall_ms, self.counter + 1)
        return Timestamp(self.wall_ms + 1, 0)


@dataclass(frozen=True, slots=True)
class SetTripField:
    """Give a trip field a value. A start date is written YYYY-MM-DD."""

    field: TripField
    value: str

    def __post_init__(self) -> None:
        if self.field not in _TRIP_FIELDS:
            raise InvalidOperationError("unknown trip field")
        _require_text(self.field, self.value)
        if self.field == "start_date" and not _is_calendar_date(self.value):
            raise InvalidOperationError("start_date must be a YYYY-MM-DD date")

    @property
    def references(self) -> tuple[OperationId, ...]:
        return ()


@dataclass(frozen=True, slots=True)
class Place:
    """A place in an ordered list, as a child of another place (ADR 0005).

    A place has the ID of the operation that made it. The parent None is the start of the list.
    """

    parent: OperationId | None
    side: Side

    def __post_init__(self) -> None:
        if self.side not in _SIDES:
            raise InvalidOperationError("side must be left or right")
        if self.parent is None and self.side == "left":
            raise InvalidOperationError("nothing comes before the start of the list")

    @property
    def references(self) -> tuple[OperationId, ...]:
        return _references_to(self.parent)


@dataclass(frozen=True, slots=True)
class AddDay:
    """Add a day, which takes the ID of this operation."""

    place: Place

    @property
    def references(self) -> tuple[OperationId, ...]:
        return self.place.references


@dataclass(frozen=True, slots=True)
class MoveDay:
    """Give a day another place. The day leaves its old one empty."""

    day: OperationId
    place: Place

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.day, *self.place.references)


@dataclass(frozen=True, slots=True)
class DeleteDay:
    """Take a day off the trip until it is restored (ADR 0003)."""

    day: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.day,)


@dataclass(frozen=True, slots=True)
class RestoreDay:
    """Bring a deleted day back to wherever its winning move put it."""

    day: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.day,)


@dataclass(frozen=True, slots=True)
class Location:
    """A point on the map, in millionths of a degree."""

    latitude_e6: int
    longitude_e6: int

    def __post_init__(self) -> None:
        _require_integer("latitude_e6", self.latitude_e6, minimum=-90_000_000, maximum=90_000_000)
        _require_integer(
            "longitude_e6", self.longitude_e6, minimum=-180_000_000, maximum=180_000_000
        )


@dataclass(frozen=True, slots=True)
class AddStop:
    """Add a stop, which takes the ID of this operation, to a day or to Ideas if day is None."""

    day: OperationId | None
    place: Place

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (*_references_to(self.day), *self.place.references)


@dataclass(frozen=True, slots=True)
class MoveStop:
    """Give a stop another position: a day, or Ideas if day is None, and a place there."""

    stop: OperationId
    day: OperationId | None
    place: Place

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.stop, *_references_to(self.day), *self.place.references)


@dataclass(frozen=True, slots=True)
class SetStopField:
    """Give a stop field a value, or clear it with None.

    A time is written HH:MM on a 24-hour clock, and a link starts with http:// or https://.
    """

    stop: OperationId
    field: StopField
    value: str | None

    def __post_init__(self) -> None:
        if self.field not in _STOP_FIELDS:
            raise InvalidOperationError("unknown stop field")
        if self.value is None:
            return
        _require_text(self.field, self.value)
        if self.field == "time" and not _TIME.fullmatch(self.value):
            raise InvalidOperationError("time must be an HH:MM time")
        if self.field == "link" and not self.value.startswith(_LINK_STARTS):
            raise InvalidOperationError("link must start with http:// or https://")

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.stop,)


@dataclass(frozen=True, slots=True)
class SetStopLocation:
    """Give a stop a location, or clear it with None."""

    stop: OperationId
    location: Location | None

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.stop,)


@dataclass(frozen=True, slots=True)
class SetVote:
    """Give the author's vote on a stop, True for yes and False for no, or take it back with None.

    The voter is the author of the operation, so nobody can vote for someone else.
    """

    stop: OperationId
    value: bool | None

    def __post_init__(self) -> None:
        if self.value is not None and type(self.value) is not bool:
            raise InvalidOperationError("a vote must be true, false or null")

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.stop,)


@dataclass(frozen=True, slots=True)
class DeleteStop:
    """Take a stop off the trip until it is restored (ADR 0003)."""

    stop: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.stop,)


@dataclass(frozen=True, slots=True)
class RestoreStop:
    """Bring a deleted stop back, with every change made to it meanwhile."""

    stop: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.stop,)


type Change = (
    SetTripField
    | AddDay
    | MoveDay
    | DeleteDay
    | RestoreDay
    | AddStop
    | MoveStop
    | SetStopField
    | SetStopLocation
    | SetVote
    | DeleteStop
    | RestoreStop
)


@dataclass(frozen=True, slots=True)
class Operation:
    """One change to a trip, made by one replica and attributed to one user."""

    id: OperationId
    timestamp: Timestamp
    author: str
    change: Change
    format_version: int = FORMAT_VERSION

    def __post_init__(self) -> None:
        _require_hex_id("author", self.author)
        _require_known_format(self.format_version)
        # Such an operation would be held forever, along with everything after it.
        if any(
            reference.replica_id == self.id.replica_id and reference.seq >= self.id.seq
            for reference in self.change.references
        ):
            raise InvalidOperationError("an operation can only refer to earlier ones")


@dataclass(frozen=True, slots=True)
class Snapshot:
    """A trip that a replica can start from without every operation that led to it (ADR 0010).

    It covers every operation up to its version vector, but holds only those that the trip still
    depends on, in an order in which they can be applied.
    """

    version_vector: Mapping[str, int]
    latest_timestamp: Timestamp
    operations: tuple[Operation, ...]

    def __post_init__(self) -> None:
        for replica_id, seq in self.version_vector.items():
            _require_hex_id("replica_id", replica_id)
            _require_integer("seq", seq, minimum=1)
        ids = {operation.id for operation in self.operations}
        if len(ids) < len(self.operations):
            raise InvalidOperationError("a snapshot can hold an operation only once")
        if any(each.seq > self.version_vector.get(each.replica_id, 0) for each in ids):
            raise InvalidOperationError("a snapshot must cover the operations it holds")
        # A reference may be missing altogether, if what it refers to no longer matters.
        later = set(ids)
        for operation in self.operations:
            if not later.isdisjoint(operation.change.references):
                raise InvalidOperationError("a snapshot must hold operations in an order to apply")
            later.discard(operation.id)


def operation_to_json(operation: Operation) -> dict[str, object]:
    """The operation as a JSON object, with its keys always in the same order (ADR 0009)."""
    return {
        "format_version": operation.format_version,
        "id": _id_to_json(operation.id),
        "timestamp": _timestamp_to_json(operation.timestamp),
        "author": operation.author,
        "change": _change_to_json(operation.change),
    }


def operation_from_json(value: object) -> Operation:
    """Read a parsed JSON value, raising InvalidOperationError unless it is a valid operation."""
    operation = _read_versioned_object(
        "operation", value, ("format_version", "id", "timestamp", "author", "change")
    )
    return Operation(
        id=_read_id("id", operation["id"]),
        timestamp=_read_timestamp("timestamp", operation["timestamp"]),
        author=operation["author"],
        change=_read_change(operation["change"]),
        format_version=operation["format_version"],
    )


def snapshot_to_json(snapshot: Snapshot) -> dict[str, object]:
    """The snapshot as a JSON object."""
    return {
        "format_version": FORMAT_VERSION,
        "version_vector": dict(sorted(snapshot.version_vector.items())),
        "latest_timestamp": _timestamp_to_json(snapshot.latest_timestamp),
        "operations": [operation_to_json(operation) for operation in snapshot.operations],
    }


def snapshot_from_json(value: object) -> Snapshot:
    """Read a parsed JSON value, raising InvalidOperationError unless it is a valid snapshot."""
    snapshot = _read_versioned_object(
        "snapshot", value, ("format_version", "version_vector", "latest_timestamp", "operations")
    )
    version_vector, operations = snapshot["version_vector"], snapshot["operations"]
    if not isinstance(version_vector, dict) or not isinstance(operations, list):
        raise InvalidOperationError("a snapshot needs a version vector and a list of operations")
    return Snapshot(
        version_vector=version_vector,
        latest_timestamp=_read_timestamp("latest_timestamp", snapshot["latest_timestamp"]),
        operations=tuple(map(operation_from_json, operations)),
    )


def _change_to_json(change: Change) -> dict[str, object]:
    match change:
        case SetTripField(field, value):
            return {"type": "set_trip_field", "field": field, "value": value}
        case AddDay(place):
            return {"type": "add_day", "place": _place_to_json(place)}
        case MoveDay(day, place):
            return {"type": "move_day", "day": _id_to_json(day), "place": _place_to_json(place)}
        case DeleteDay(day):
            return {"type": "delete_day", "day": _id_to_json(day)}
        case RestoreDay(day):
            return {"type": "restore_day", "day": _id_to_json(day)}
        case AddStop(target_day, place):
            return {
                "type": "add_stop",
                "day": _optional_id_to_json(target_day),
                "place": _place_to_json(place),
            }
        case MoveStop(stop, target_day, place):
            return {
                "type": "move_stop",
                "stop": _id_to_json(stop),
                "day": _optional_id_to_json(target_day),
                "place": _place_to_json(place),
            }
        case SetStopField(stop, stop_field, text):
            return {
                "type": "set_stop_field",
                "stop": _id_to_json(stop),
                "field": stop_field,
                "value": text,
            }
        case SetStopLocation(stop, location):
            return {
                "type": "set_stop_location",
                "stop": _id_to_json(stop),
                "location": None if location is None else _location_to_json(location),
            }
        case SetVote(stop, vote):
            return {"type": "set_vote", "stop": _id_to_json(stop), "value": vote}
        case DeleteStop(stop):
            return {"type": "delete_stop", "stop": _id_to_json(stop)}
        case RestoreStop(stop):
            return {"type": "restore_stop", "stop": _id_to_json(stop)}


def _optional_id_to_json(operation_id: OperationId | None) -> dict[str, object] | None:
    return None if operation_id is None else _id_to_json(operation_id)


def _id_to_json(operation_id: OperationId) -> dict[str, object]:
    return {"replica_id": operation_id.replica_id, "seq": operation_id.seq}


def _timestamp_to_json(timestamp: Timestamp) -> dict[str, object]:
    return {"wall_ms": timestamp.wall_ms, "counter": timestamp.counter}


def _place_to_json(place: Place) -> dict[str, object]:
    return {"parent": _optional_id_to_json(place.parent), "side": place.side}


def _location_to_json(location: Location) -> dict[str, object]:
    return {"latitude_e6": location.latitude_e6, "longitude_e6": location.longitude_e6}


def _read_change(value: object) -> Change:
    match value.get("type") if isinstance(value, dict) else None:
        case "set_trip_field":
            change = _read_object("change", value, ("type", "field", "value"))
            return SetTripField(change["field"], change["value"])
        case "add_day":
            change = _read_object("change", value, ("type", "place"))
            return AddDay(_read_place(change["place"]))
        case "move_day":
            change = _read_object("change", value, ("type", "day", "place"))
            return MoveDay(_read_id("day", change["day"]), _read_place(change["place"]))
        case "delete_day":
            change = _read_object("change", value, ("type", "day"))
            return DeleteDay(_read_id("day", change["day"]))
        case "restore_day":
            change = _read_object("change", value, ("type", "day"))
            return RestoreDay(_read_id("day", change["day"]))
        case "add_stop":
            change = _read_object("change", value, ("type", "day", "place"))
            return AddStop(_read_optional_id("day", change["day"]), _read_place(change["place"]))
        case "move_stop":
            change = _read_object("change", value, ("type", "stop", "day", "place"))
            return MoveStop(
                _read_id("stop", change["stop"]),
                _read_optional_id("day", change["day"]),
                _read_place(change["place"]),
            )
        case "set_stop_field":
            change = _read_object("change", value, ("type", "stop", "field", "value"))
            return SetStopField(_read_id("stop", change["stop"]), change["field"], change["value"])
        case "set_stop_location":
            change = _read_object("change", value, ("type", "stop", "location"))
            return SetStopLocation(
                _read_id("stop", change["stop"]), _read_location(change["location"])
            )
        case "set_vote":
            change = _read_object("change", value, ("type", "stop", "value"))
            return SetVote(_read_id("stop", change["stop"]), change["value"])
        case "delete_stop":
            change = _read_object("change", value, ("type", "stop"))
            return DeleteStop(_read_id("stop", change["stop"]))
        case "restore_stop":
            change = _read_object("change", value, ("type", "stop"))
            return RestoreStop(_read_id("stop", change["stop"]))
        case _:
            raise InvalidOperationError("unknown change type")


def _read_id(name: str, value: object) -> OperationId:
    operation_id = _read_object(name, value, ("replica_id", "seq"))
    return OperationId(operation_id["replica_id"], operation_id["seq"])


def _read_optional_id(name: str, value: object) -> OperationId | None:
    return None if value is None else _read_id(name, value)


def _read_timestamp(name: str, value: object) -> Timestamp:
    timestamp = _read_object(name, value, ("wall_ms", "counter"))
    return Timestamp(timestamp["wall_ms"], timestamp["counter"])


def _read_place(value: object) -> Place:
    place = _read_object("place", value, ("parent", "side"))
    return Place(_read_optional_id("parent", place["parent"]), place["side"])


def _read_location(value: object) -> Location | None:
    if value is None:
        return None
    location = _read_object("location", value, ("latitude_e6", "longitude_e6"))
    return Location(location["latitude_e6"], location["longitude_e6"])


# The values are Any because the dataclasses check them.
def _read_object(name: str, value: object, keys: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict) or value.keys() != set(keys):
        raise InvalidOperationError(f"{name} must be an object with the keys {', '.join(keys)}")
    return value


def _read_versioned_object(name: str, value: object, keys: tuple[str, ...]) -> dict[str, Any]:
    # First, because a newer format may have a different shape.
    if isinstance(value, dict):
        _require_known_format(value.get("format_version"))
    return _read_object(name, value, keys)


def _require_hex_id(name: str, value: object) -> None:
    if not isinstance(value, str) or not is_hex_id(value):
        raise InvalidOperationError(f"{name} must be lowercase hexadecimal")


def _require_integer(name: str, value: object, *, minimum: int, maximum: int = MAX_INTEGER) -> None:
    # A bool is an int in Python, but not in JSON.
    if type(value) is not int or not minimum <= value <= maximum:
        raise InvalidOperationError(f"{name} must be an integer from {minimum} to {maximum}")


def _require_text(name: str, value: object) -> None:
    if not isinstance(value, str) or _UNSTORABLE.search(value):
        raise InvalidOperationError(f"{name} must be text without NUL or lone surrogates")


def _require_known_format(version: Any) -> None:
    _require_integer("format_version", version, minimum=1)
    if version > FORMAT_VERSION:
        raise InvalidOperationError("format_version is too new")


def _references_to(operation_id: OperationId | None) -> tuple[OperationId, ...]:
    return () if operation_id is None else (operation_id,)


def _is_calendar_date(value: str) -> bool:
    try:
        # fromisoformat also reads other ways of writing a date, which the port would not.
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False
