"""How much a trip stores: every operation, and the snapshot that replicas start from."""

import asyncio
import time
from collections.abc import Sequence
from dataclasses import dataclass
from random import Random

from psycopg import AsyncConnection
from waypoint_core import Replica, operation_from_json
from waypoint_server.history import append_operations, find_missing_operations
from waypoint_server.snapshots import build_snapshot
from waypoint_server.users import User

from .planning import MAX_STOPS_PER_TRIP, Planner
from .trips import Trips

EDITORS = 4
# What one person does before the next one takes over.
OPERATIONS_PER_TURN = 50


@dataclass(frozen=True)
class Storage:
    operations: int
    # As JSON text, in the form in which both are sent to a replica that opens the trip.
    operation_bytes: int
    snapshot_operations: int
    snapshot_bytes: int
    # As Postgres keeps them, compressed where it does that, without indexes.
    operation_disk_bytes: int
    snapshot_disk_bytes: int


def measure_storage(trips: Trips, database_url: str, counts: Sequence[int]) -> list[Storage]:
    """Plan one trip and measure it each time it has this many operations."""
    [seats] = trips.create(1, EDITORS)
    return asyncio.run(
        _measure(
            database_url,
            seats[0].trip_id,
            [(User(id=each.user_id, email=""), each.replica_id) for each in seats],
            sorted(counts),
        )
    )


async def _measure(
    database_url: str, trip_id: str, editors: Sequence[tuple[User, str]], counts: Sequence[int]
) -> list[Storage]:
    async with await AsyncConnection.connect(database_url, autocommit=True) as database:
        stored = await find_missing_operations(database, trip_id, {})
        replicas = [Replica(replica_id, user.id) for user, replica_id in editors]
        for replica in replicas:
            replica.receive(map(operation_from_json, stored))
        planner = Planner(replicas, MAX_STOPS_PER_TRIP, Random(trip_id))
        total = len(stored)
        turn = 0
        measured = []
        for count in counts:
            while total < count:
                author = turn % len(editors)
                user, _ = editors[author]
                operations = [
                    planner.change(replicas[author], time.time_ns() // 1_000_000)
                    for _ in range(min(OPERATIONS_PER_TURN, count - total))
                ]
                # What a server does with the operations it receives.
                appended = await append_operations(database, trip_id, user, operations)
                if appended.refusal:
                    raise appended.refusal
                total += len(operations)
                turn += 1
            await build_snapshot(database, trip_id)
            measured.append(await _read_sizes(database, trip_id))
    return measured


async def _read_sizes(database: AsyncConnection, trip_id: str) -> Storage:
    cursor = await database.execute(
        """
        SELECT count(*), sum(octet_length(operation::text)), operation_count,
          octet_length(snapshot::text),
          sum(pg_column_size(operations.*)), pg_column_size(snapshot)
        FROM operations JOIN snapshots USING (trip_id)
        WHERE trip_id = %s GROUP BY snapshots.trip_id
        """,
        [trip_id],
    )
    row = await cursor.fetchone()
    assert row is not None
    return Storage(*map(int, row))
