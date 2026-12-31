import re
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal, get_args

from waypoint_core.ids import is_hex_id

FORMAT_VERSION = 1
# The largest integer that JavaScript holds exactly.
MAX_INTEGER = 2**53 - 1

type TripField = Literal["name", "start_date", "destination"]

_TRIP_FIELDS: tuple[TripField, ...] = get_args(TripField.__value__)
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


@dataclass(frozen=True, slots=True)
class Operation:
    """One change to a trip, made by one replica and attributed to one user."""

    id: OperationId
    timestamp: Timestamp
    author: str
    change: SetTripField
    format_version: int = FORMAT_VERSION

    def __post_init__(self) -> None:
        _require_hex_id("author", self.author)
        _require_known_format(self.format_version)


def operation_to_json(operation: Operation) -> dict[str, object]:
    """The operation as a JSON object, with its keys always in the same order (ADR 0009)."""
    return {
        "format_version": operation.format_version,
        "id": {"replica_id": operation.id.replica_id, "seq": operation.id.seq},
        "timestamp": {
            "wall_ms": operation.timestamp.wall_ms,
            "counter": operation.timestamp.counter,
        },
        "author": operation.author,
        "change": {
            "type": "set_trip_field",
            "field": operation.change.field,
            "value": operation.change.value,
        },
    }


def operation_from_json(value: object) -> Operation:
    """Read a parsed JSON value, raising InvalidOperationError unless it is a valid operation."""
    # First, because a newer format may have a different shape.
    if isinstance(value, dict):
        _require_known_format(value.get("format_version"))
    operation = _read_object(
        "operation", value, ("format_version", "id", "timestamp", "author", "change")
    )
    operation_id = _read_object("id", operation["id"], ("replica_id", "seq"))
    timestamp = _read_object("timestamp", operation["timestamp"], ("wall_ms", "counter"))
    change = _read_object("change", operation["change"], ("type", "field", "value"))
    if change["type"] != "set_trip_field":
        raise InvalidOperationError("unknown change type")
    return Operation(
        id=OperationId(operation_id["replica_id"], operation_id["seq"]),
        timestamp=Timestamp(timestamp["wall_ms"], timestamp["counter"]),
        author=operation["author"],
        change=SetTripField(change["field"], change["value"]),
        format_version=operation["format_version"],
    )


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
