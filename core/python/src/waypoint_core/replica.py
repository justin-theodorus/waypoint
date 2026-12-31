from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from waypoint_core.ids import is_hex_id
from waypoint_core.operations import (
    Operation,
    OperationId,
    SetTripField,
    Timestamp,
    TripField,
)


@dataclass(frozen=True, slots=True)
class Trip:
    """What a trip says now. A field is None until someone sets it."""

    name: str | None
    start_date: str | None
    destination: str | None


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
        self._held: dict[OperationId, Operation] = {}
        self._field_winners: dict[TripField, Operation] = {}

    def set_trip_field(self, field: TripField, value: str, *, now_ms: int) -> Operation:
        """Change a field here and return the operation to send to the other replicas.

        now_ms is the wall clock in milliseconds since the Unix epoch.
        """
        operation = Operation(
            id=self._next_id(self._replica_id),
            timestamp=self._latest.next(now_ms),
            author=self._author,
            change=SetTripField(field, value),
        )
        self._apply(operation)
        return operation

    def receive(self, operations: Iterable[Operation]) -> None:
        """Take in operations from elsewhere, in any order and any number of times.

        An operation is held, and does not show, until the earlier ones of its replica are here.
        """
        for operation in operations:
            replica_id = operation.id.replica_id
            if operation.id < self._next_id(replica_id):
                continue
            self._held.setdefault(operation.id, operation)
            while ready := self._held.pop(self._next_id(replica_id), None):
                self._apply(ready)

    def trip(self) -> Trip:
        return Trip(
            name=self._field_value("name"),
            start_date=self._field_value("start_date"),
            destination=self._field_value("destination"),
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

    def _next_id(self, replica_id: str) -> OperationId:
        return OperationId(replica_id, self._vector.get(replica_id, 0) + 1)

    def _apply(self, operation: Operation) -> None:
        self._vector[operation.id.replica_id] = operation.id.seq
        self._latest = max(self._latest, operation.timestamp)
        self._applied.append(operation)
        field = operation.change.field
        winner = self._field_winners.get(field)
        if winner is None or _precedence(operation) > _precedence(winner):
            self._field_winners[field] = operation

    def _field_value(self, field: TripField) -> str | None:
        winner = self._field_winners.get(field)
        return None if winner is None else winner.change.value


def _precedence(operation: Operation) -> tuple[Timestamp, OperationId]:
    """The operation with the higher precedence wins: the later one, then the higher replica ID."""
    return operation.timestamp, operation.id
