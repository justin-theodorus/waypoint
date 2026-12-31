"""What must be true of a trip after everything that was broken works again."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from psycopg import AsyncConnection
from waypoint_core import (
    Operation,
    OperationId,
    Replica,
    Trip,
    operation_from_json,
    operation_to_json,
)

MAX_NAMED = 3
# What Uvicorn and asyncio say about an exception that the server did not expect.
UNEXPECTED_ERRORS = ("Exception in ASGI application", "exception was never retrieved")

type StoredOperations = Mapping[OperationId, dict[str, Any]]
"""What Postgres has of a trip, in an order to apply."""


@dataclass(frozen=True)
class MemberRecord:
    """What one simulated member knows at the end."""

    name: str
    made: Sequence[Operation]
    acknowledged: Sequence[Operation]
    trip: Trip


async def read_stored_operations(database_url: str, trip_id: str) -> StoredOperations:
    async with await AsyncConnection.connect(database_url) as connection:
        cursor = await connection.execute(
            """
            SELECT replica_id, seq, operation FROM operations
            WHERE trip_id = %s ORDER BY position
            """,
            [trip_id],
        )
        rows = await cursor.fetchall()
    return {OperationId(replica_id, seq): operation for replica_id, seq, operation in rows}


def find_problems(
    existing: StoredOperations,
    stored: StoredOperations,
    records: Sequence[MemberRecord],
    fresh: Trip | None,
) -> list[str]:
    """Everything that is wrong, in words. The existing operations are from before the members.

    The fresh trip is what a new replica reads, or None if it could not join.
    """
    problems = []
    for record in records:
        if lost := [each.id for each in record.acknowledged if each.id not in stored]:
            problems.append(f"{record.name}: acknowledged but not in Postgres: {_name(lost)}")
        if altered := [
            each.id
            for each in record.made
            if each.id in stored and stored[each.id] != operation_to_json(each)
        ]:
            problems.append(f"{record.name}: stored differently than made: {_name(altered)}")
        if pending := [each.id for each in record.made[len(record.acknowledged) :]]:
            problems.append(f"{record.name}: never acknowledged: {_name(pending)}")

    made = {each.id for record in records for each in record.made}
    if unknown := [each for each in stored if each not in made and each not in existing]:
        problems.append(f"in Postgres, but nobody made them: {_name(unknown)}")
    if gone := [each for each in existing if each not in stored]:
        problems.append(f"in Postgres before, but no longer: {_name(gone)}")

    expected = _read_trip(stored)
    problems += [
        f"{record.name}: reads another trip than the operations in Postgres make"
        for record in records
        if record.trip != expected
    ]
    if fresh is None:
        problems.append("a new replica could not join")
    elif fresh != expected:
        problems.append("a new replica reads another trip than the operations in Postgres make")
    return problems


def count_unexpected_errors(server_log: str) -> int:
    return sum(server_log.count(each) for each in UNEXPECTED_ERRORS)


def _read_trip(stored: StoredOperations) -> Trip:
    replica = Replica(uuid4().hex, uuid4().hex)
    replica.receive(map(operation_from_json, stored.values()))
    return replica.trip()


def _name(operations: Sequence[OperationId]) -> str:
    named = ", ".join(f"{each.replica_id}:{each.seq}" for each in operations[:MAX_NAMED])
    more = len(operations) - MAX_NAMED
    return f"{named} and {more} more" if more > 0 else named
