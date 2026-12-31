import re
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal, get_args

from waypoint_core.ids import is_hex_id

FORMAT_VERSION = 1
# The largest integer that JavaScript holds exactly.
MAX_INTEGER = 2**53 - 1

type TripField = Literal["name", "start_date", "destination"]
type Side = Literal["left", "right"]

_TRIP_FIELDS: tuple[TripField, ...] = get_args(TripField.__value__)
_SIDES: tuple[Side, ...] = get_args(Side.__value__)
# Postgres cannot store NUL in text, and half of a surrogate pair cannot be written as UTF-8.
_UNSTORABLE = re.compile(r"[\0\ud800-\udfff]")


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
        if not isinstance(self.value, str) or _UNSTORABLE.search(self.value):
            raise InvalidOperationError(f"{self.field} must be text without NUL or lone surrogates")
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
        return () if self.parent is None else (self.parent,)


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


type Change = SetTripField | AddDay | MoveDay | DeleteDay | RestoreDay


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


def operation_to_json(operation: Operation) -> dict[str, object]:
    """The operation as a JSON object, with its keys always in the same order (ADR 0009)."""
    return {
        "format_version": operation.format_version,
        "id": _id_to_json(operation.id),
        "timestamp": {
            "wall_ms": operation.timestamp.wall_ms,
            "counter": operation.timestamp.counter,
        },
        "author": operation.author,
        "change": _change_to_json(operation.change),
    }


def operation_from_json(value: object) -> Operation:
    """Read a parsed JSON value, raising InvalidOperationError unless it is a valid operation."""
    # First, because a newer format may have a different shape.
    if isinstance(value, dict):
        _require_known_format(value.get("format_version"))
    operation = _read_object(
        "operation", value, ("format_version", "id", "timestamp", "author", "change")
    )
    timestamp = _read_object("timestamp", operation["timestamp"], ("wall_ms", "counter"))
    return Operation(
        id=_read_id("id", operation["id"]),
        timestamp=Timestamp(timestamp["wall_ms"], timestamp["counter"]),
        author=operation["author"],
        change=_read_change(operation["change"]),
        format_version=operation["format_version"],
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


def _id_to_json(operation_id: OperationId) -> dict[str, object]:
    return {"replica_id": operation_id.replica_id, "seq": operation_id.seq}


def _place_to_json(place: Place) -> dict[str, object]:
    parent = None if place.parent is None else _id_to_json(place.parent)
    return {"parent": parent, "side": place.side}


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
        case _:
            raise InvalidOperationError("unknown change type")


def _read_id(name: str, value: object) -> OperationId:
    operation_id = _read_object(name, value, ("replica_id", "seq"))
    return OperationId(operation_id["replica_id"], operation_id["seq"])


def _read_place(value: object) -> Place:
    place = _read_object("place", value, ("parent", "side"))
    parent = None if place["parent"] is None else _read_id("parent", place["parent"])
    return Place(parent, place["side"])


# The values are Any because the dataclasses check them.
def _read_object(name: str, value: object, keys: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(value, dict) or value.keys() != set(keys):
        raise InvalidOperationError(f"{name} must be an object with the keys {', '.join(keys)}")
    return value


def _require_hex_id(name: str, value: object) -> None:
    if not isinstance(value, str) or not is_hex_id(value):
        raise InvalidOperationError(f"{name} must be lowercase hexadecimal")


def _require_integer(name: str, value: object, *, minimum: int) -> None:
    # A bool is an int in Python, but not in JSON.
    if type(value) is not int or not minimum <= value <= MAX_INTEGER:
        raise InvalidOperationError(f"{name} must be an integer from {minimum} to {MAX_INTEGER}")


def _require_known_format(version: Any) -> None:
    _require_integer("format_version", version, minimum=1)
    if version > FORMAT_VERSION:
        raise InvalidOperationError("format_version is too new")


def _is_calendar_date(value: str) -> bool:
    try:
        # fromisoformat also reads other ways of writing a date, which the port would not.
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False
