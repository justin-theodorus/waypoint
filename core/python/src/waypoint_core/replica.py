from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta

from waypoint_core.fugue import FugueList
from waypoint_core.ids import is_hex_id
from waypoint_core.operations import (
    AddDay,
    Change,
    DeleteDay,
    MoveDay,
    Operation,
    OperationId,
    Place,
    RestoreDay,
    SetTripField,
    Timestamp,
    TripField,
)
from waypoint_core.registers import Registers


@dataclass(frozen=True, slots=True)
class Day:
    """A day that is on the trip.

    Its date is None until the trip has a start date, and past the last one a calendar can write.
    """

    id: OperationId
    date: str | None


@dataclass(frozen=True, slots=True)
class Trip:
    """What a trip says now, with its days in order. A field is None until someone sets it."""

    name: str | None
    start_date: str | None
    destination: str | None
    days: tuple[Day, ...]


class Replica:
    """One replica's copy of one trip.

    Sequence numbers and version vectors belong to the trip, so a replica that holds several trips
    counts from 1 in each. To reopen a saved replica, receive its saved operations before making a
    change. Otherwise the change would reuse a sequence number.
    """

    def __init__(self, replica_id: str, author: str) -> None:
        if not is_hex_id(replica_id) or not is_hex_id(author):
            raise ValueError("replica_id and author must be lowercase hexadecimal")
        self._replica_id = replica_id
        self._author = author
        self._latest = Timestamp(0, 0)
        self._vector: dict[str, int] = {}
        # In the order they were applied, so nothing comes before an operation it depends on.
        self._applied: list[Operation] = []
        # Held operations, under the first missing operation that each one waits for.
        self._held: dict[OperationId, dict[OperationId, Operation]] = {}
        self._fields = Registers[TripField, str]()
        self._day_places = FugueList()
        # Which place each day is in. The other places in the list are empty.
        self._day_positions = Registers[OperationId, OperationId]()
        self._day_deletions = Registers[OperationId, bool]()

    def set_trip_field(self, field: TripField, value: str, *, now_ms: int) -> Operation:
        """Change a field here and return the operation to send to the other replicas.

        now_ms is the wall clock in milliseconds since the Unix epoch.
        """
        return self._change(SetTripField(field, value), now_ms)

    def add_day(self, *, after: OperationId | None, now_ms: int) -> Operation:
        """Add a day directly after another one, or first if after is None.

        The ID of the returned operation is the ID of the day.
        """
        return self._change(AddDay(self._place_after(after)), now_ms)

    def move_day(self, day: OperationId, *, after: OperationId | None, now_ms: int) -> Operation:
        """Move a day directly after another one, or first if after is None."""
        self._require_day(day)
        return self._change(MoveDay(day, self._place_after(after)), now_ms)

    def delete_day(self, day: OperationId, *, now_ms: int) -> Operation:
        self._require_day(day)
        return self._change(DeleteDay(day), now_ms)

    def restore_day(self, day: OperationId, *, now_ms: int) -> Operation:
        """Bring back a deleted day, to where the winning move put it."""
        if not self._day_deletions.get(day):
            raise ValueError("the day is not deleted")
        return self._change(RestoreDay(day), now_ms)

    def receive(self, operations: Iterable[Operation]) -> None:
        """Take in operations from elsewhere, in any order and any number of times.

        An operation is held, and does not show, until the earlier ones of its replica and the ones
        it refers to are here.
        """
        for operation in operations:
            arrived = [operation]
            while arrived:
                candidate = arrived.pop()
                if self._has(candidate.id):
                    continue
                missing = self._first_missing(candidate)
                if missing is None:
                    self._apply(candidate)
                    arrived.extend(self._held.pop(candidate.id, {}).values())
                else:
                    self._held.setdefault(missing, {}).setdefault(candidate.id, candidate)

    def trip(self) -> Trip:
        start_date = self._fields.get("start_date")
        return Trip(
            name=self._fields.get("name"),
            start_date=start_date,
            destination=self._fields.get("destination"),
            days=tuple(
                Day(day, _date_after(start_date, index))
                for index, day in enumerate(self._shown_days())
            ),
        )

    def version_vector(self) -> dict[str, int]:
        """The last sequence number applied from each replica. Held operations do not count."""
        return dict(self._vector)

    def missing_from(self, version_vector: Mapping[str, int]) -> list[Operation]:
        """The operations applied here that a replica with this version vector does not have."""
        return [
            operation
            for operation in self._applied
            if operation.id.seq > version_vector.get(operation.id.replica_id, 0)
        ]

    def _change(self, change: Change, now_ms: int) -> Operation:
        operation = Operation(
            id=OperationId(self._replica_id, self._vector.get(self._replica_id, 0) + 1),
            timestamp=self._latest.next(now_ms),
            author=self._author,
            change=change,
        )
        self.receive([operation])
        return operation

    def _has(self, operation_id: OperationId) -> bool:
        return operation_id.seq <= self._vector.get(operation_id.replica_id, 0)

    def _first_missing(self, operation: Operation) -> OperationId | None:
        """The first operation not applied here that this one has to wait for."""
        replica_id, seq = operation.id.replica_id, operation.id.seq
        previous = () if seq == 1 else (OperationId(replica_id, seq - 1),)
        needed = (*previous, *operation.change.references)
        return next((each for each in needed if not self._has(each)), None)

    def _apply(self, operation: Operation) -> None:
        self._vector[operation.id.replica_id] = operation.id.seq
        self._latest = max(self._latest, operation.timestamp)
        self._applied.append(operation)
        match operation.change:
            case SetTripField(field, value):
                self._fields.write(field, value, operation)
            case AddDay(place):
                self._put_day(operation.id, place, operation)
            case MoveDay(day, place):
                if self._day_positions.get(day) is not None:
                    self._put_day(day, place, operation)
            case DeleteDay(day):
                self._day_deletions.write(day, True, operation)
            case RestoreDay(day):
                self._day_deletions.write(day, False, operation)

    def _put_day(self, day: OperationId, place: Place, operation: Operation) -> None:
        # Raising here would block the replica that made it, so it has no effect instead.
        if place.parent not in self._day_places:
            return
        self._day_places.add(operation.id, place)
        self._day_positions.write(day, operation.id, operation)

    def _shown_days(self) -> list[OperationId]:
        day_in = {
            place_id: day
            for day, place_id in self._day_positions.values().items()
            if not self._day_deletions.get(day)
        }
        return [day_in[place_id] for place_id in self._day_places if place_id in day_in]

    def _require_day(self, day: OperationId) -> None:
        if self._day_positions.get(day) is None or self._day_deletions.get(day):
            raise ValueError("the day is not on the trip")

    def _place_after(self, day: OperationId | None) -> Place:
        if day is None:
            return self._day_places.place_after(None)
        self._require_day(day)
        return self._day_places.place_after(self._day_positions.get(day))


def _date_after(start_date: str | None, day_count: int) -> str | None:
    if start_date is None:
        return None
    start = date.fromisoformat(start_date)
    if day_count > (date.max - start).days:
        return None
    return (start + timedelta(days=day_count)).isoformat()
