import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal, get_args

from waypoint_core.ids import is_hex_id

FORMAT_VERSION = 1
# The largest integer that JavaScript holds exactly.
MAX_INTEGER = 2**53 - 1
# In minor units. JavaScript can then add up 9,000 of the largest expenses exactly.
MAX_AMOUNT = 10**12
# How far ahead of the server's clock an operation may be (ADR 0001).
MAX_CLOCK_LEAD_MS = 60 * 1000

type TripField = Literal["name", "start_date", "destination"]
type StopField = Literal["name", "time", "notes", "link"]
type Side = Literal["left", "right"]

_TRIP_FIELDS: tuple[TripField, ...] = get_args(TripField.__value__)
_STOP_FIELDS: tuple[StopField, ...] = get_args(StopField.__value__)
_SIDES: tuple[Side, ...] = get_args(Side.__value__)
# Postgres cannot store NUL in text, and half of a surrogate pair cannot be written as UTF-8.
_UNSTORABLE = re.compile(r"[\0\ud800-\udfff]")
_CURRENCY = re.compile(r"[A-Z]{3}")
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


@dataclass(frozen=True, slots=True)
class AddTraveller:
    """Add a traveller, who takes the ID of this operation."""

    name: str

    def __post_init__(self) -> None:
        _require_text("name", self.name)

    @property
    def references(self) -> tuple[OperationId, ...]:
        return ()


@dataclass(frozen=True, slots=True)
class SetTravellerName:
    traveller: OperationId
    name: str

    def __post_init__(self) -> None:
        _require_text("name", self.name)

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.traveller,)


@dataclass(frozen=True, slots=True)
class SetTravellerMember:
    """Link a traveller to a member, by the ID of that user, or to nobody with None."""

    traveller: OperationId
    member: str | None

    def __post_init__(self) -> None:
        if self.member is not None:
            _require_hex_id("member", self.member)

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.traveller,)


@dataclass(frozen=True, slots=True)
class DeleteTraveller:
    """Take a traveller off the trip until restored (ADR 0003). Their expenses stay."""

    traveller: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.traveller,)


@dataclass(frozen=True, slots=True)
class RestoreTraveller:
    """Bring a deleted traveller back, with every change made to them meanwhile."""

    traveller: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.traveller,)


@dataclass(frozen=True, slots=True)
class EqualSplit:
    """Split an amount equally. Whoever has the lowest IDs carries the leftover units (ADR 0011)."""

    travellers: tuple[OperationId, ...]

    def __post_init__(self) -> None:
        _require_different_travellers(self.travellers)


@dataclass(frozen=True, slots=True)
class Share:
    """What one traveller carries of an expense, in minor units."""

    traveller: OperationId
    amount: int

    def __post_init__(self) -> None:
        _require_integer("amount", self.amount, minimum=1, maximum=MAX_AMOUNT)


@dataclass(frozen=True, slots=True)
class ExactSplit:
    """Split an amount into shares, which must add up to it."""

    shares: tuple[Share, ...]

    def __post_init__(self) -> None:
        _require_different_travellers(self.travellers)

    @property
    def travellers(self) -> tuple[OperationId, ...]:
        return tuple(share.traveller for share in self.shares)


type Split = EqualSplit | ExactSplit


@dataclass(frozen=True, slots=True)
class Revision:
    """A complete statement of an expense, in whole minor units of a currency such as EUR."""

    description: str
    amount: int
    currency: str
    payer: OperationId
    split: Split

    def __post_init__(self) -> None:
        _require_text("description", self.description)
        _require_integer("amount", self.amount, minimum=1, maximum=MAX_AMOUNT)
        if not isinstance(self.currency, str) or not _CURRENCY.fullmatch(self.currency):
            raise InvalidOperationError("currency must be three capital letters")
        if isinstance(self.split, ExactSplit) and self.amount != sum(
            share.amount for share in self.split.shares
        ):
            raise InvalidOperationError("shares must add up to the amount")

    @property
    def travellers(self) -> tuple[OperationId, ...]:
        """Everyone who is part of the expense. The payer can be there twice."""
        return (self.payer, *self.split.travellers)

    @property
    def is_repayment(self) -> bool:
        """Whether one traveller paid entirely for another."""
        return len(self.split.travellers) == 1 and self.split.travellers[0] != self.payer


@dataclass(frozen=True, slots=True)
class AddExpense:
    """Add an expense, which takes the ID of this operation."""

    revision: Revision

    @property
    def references(self) -> tuple[OperationId, ...]:
        return self.revision.travellers


@dataclass(frozen=True, slots=True)
class CorrectExpense:
    """Add a revision to an expense. Only the latest one counts."""

    expense: OperationId
    revision: Revision

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.expense, *self.revision.travellers)


@dataclass(frozen=True, slots=True)
class DeleteExpense:
    """Take an expense off the trip and out of the balances until it is restored (ADR 0003)."""

    expense: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.expense,)


@dataclass(frozen=True, slots=True)
class RestoreExpense:
    """Bring a deleted expense back, with the latest revision added to it."""

    expense: OperationId

    @property
    def references(self) -> tuple[OperationId, ...]:
        return (self.expense,)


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
    | AddTraveller
    | SetTravellerName
    | SetTravellerMember
    | DeleteTraveller
    | RestoreTraveller
    | AddExpense
    | CorrectExpense
    | DeleteExpense
    | RestoreExpense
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
        require_known_format(self.format_version)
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


def _require_different_travellers(travellers: tuple[OperationId, ...]) -> None:
    if not travellers or len(set(travellers)) < len(travellers):
        raise InvalidOperationError("a split needs at least one traveller, and each only once")


def require_known_format(version: Any) -> None:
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
