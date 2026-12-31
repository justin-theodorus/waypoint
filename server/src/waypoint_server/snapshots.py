"""Snapshots, which let a replica start without reading every operation of a trip (ADR 0016)."""

import asyncio
import json
import logging
import sys
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass

from psycopg import AsyncConnection
from psycopg.types.json import Json, Jsonb
from psycopg_pool import AsyncConnectionPool
from waypoint_core import (
    Replica,
    operation_from_json,
    snapshot_from_json,
    snapshot_to_json,
)

from waypoint_server.history import find_missing_operations, read_version_vector
from waypoint_server.users import new_id

OPERATIONS_PER_SNAPSHOT = 500
BUILD_TIMEOUT_SECONDS = 5 * 60

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class CatchUp:
    """What a replica needs to have everything that is stored of a trip."""

    # As JSON text, or None if the operations are enough.
    snapshot: str | None
    # In an order to apply, after the snapshot.
    operations: list[dict[str, object]]
    # What was stored at the time. The operations may include later ones.
    version_vector: dict[str, int]


async def read_catch_up(
    connection: AsyncConnection, trip_id: str, version_vector: Mapping[str, int]
) -> CatchUp:
    """What a replica with this version vector lacks. A new replica gets a snapshot if there is one.

    With a snapshot come all operations after it, also those that the replica has already.
    """
    snapshot: str | None = None
    if await _is_snapshot_shorter(connection, trip_id, version_vector):
        cursor = await connection.execute(
            "SELECT version_vector, snapshot::text FROM snapshots WHERE trip_id = %s", [trip_id]
        )
        if row := await cursor.fetchone():
            version_vector, snapshot = row
    stored = await read_version_vector(connection, trip_id)
    operations = await find_missing_operations(connection, trip_id, version_vector)
    return CatchUp(snapshot, operations, stored)


def load_replica(catch_up: CatchUp) -> Replica:
    """A replica that has all of this, to read the trip from. It takes a while on a long trip."""
    if catch_up.snapshot is None:
        replica = Replica(new_id(), new_id())
    else:
        snapshot = snapshot_from_json(json.loads(catch_up.snapshot))
        replica = Replica(new_id(), new_id(), snapshot)
    replica.receive(map(operation_from_json, catch_up.operations))
    return replica


async def build_snapshot(connection: AsyncConnection, trip_id: str) -> None:
    """Save a snapshot of everything stored so far. Keeps this process busy on a long trip."""
    async with connection.transaction():
        # One at a time and each from the one before, so that a snapshot never covers less than
        # an earlier one.
        await connection.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"{trip_id} snapshot"]
        )
        catch_up = await read_catch_up(connection, trip_id, {})
        if not catch_up.operations:
            return
        snapshot = load_replica(catch_up).snapshot()
        await connection.execute(
            """
            INSERT INTO snapshots (trip_id, version_vector, operation_count, snapshot)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (trip_id) DO UPDATE SET
              version_vector = excluded.version_vector,
              operation_count = excluded.operation_count,
              snapshot = excluded.snapshot
            """,
            [
                trip_id,
                Jsonb(dict(snapshot.version_vector)),
                len(snapshot.operations),
                Json(snapshot_to_json(snapshot)),
            ],
        )


class SnapshotBuilder:
    """Builds snapshots in the background, one at a time.

    Each is built by another process, because the core would hold up everyone on this server while
    it reads a long trip, also in a thread.
    """

    def __init__(self, postgres: AsyncConnectionPool) -> None:
        self._postgres = postgres
        self._due = asyncio.Queue[str]()
        # How many operations each trip had when it was last looked at here.
        self._seen: dict[str, int] = {}

    def note_stored(self, trip_id: str, operation_count: int) -> None:
        """Have a snapshot built if the trip has enough operations since the last one."""
        if operation_count - self._seen.get(trip_id, 0) >= OPERATIONS_PER_SNAPSHOT:
            # Now and not once it is built, so that one that fails is not tried again at once.
            self._seen[trip_id] = operation_count
            self._due.put_nowait(trip_id)

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        building = asyncio.create_task(self._build_all())
        try:
            yield
        finally:
            building.cancel()
            with suppress(asyncio.CancelledError):
                await building

    async def _build_all(self) -> None:
        while True:
            trip_id = await self._due.get()
            try:
                await self._build_if_due(trip_id)
            except Exception:
                logger.exception("Could not build a snapshot of trip %s", trip_id)

    async def _build_if_due(self, trip_id: str) -> None:
        async with self._postgres.connection() as connection:
            stored = await read_version_vector(connection, trip_id)
            covered = await _read_covered(connection, trip_id)
        covered_count = sum(covered.values())
        if sum(stored.values()) - covered_count < OPERATIONS_PER_SNAPSHOT:
            # Another server built one, or this one did before it was restarted.
            self._seen[trip_id] = covered_count
            return
        await _build_in_another_process(trip_id)


async def _build_in_another_process(trip_id: str) -> None:
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "waypoint_server", "build-snapshot", trip_id
    )
    try:
        async with asyncio.timeout(BUILD_TIMEOUT_SECONDS):
            status = await process.wait()
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if status != 0:
        raise RuntimeError(f"the process exited with status {status}")


async def _read_covered(connection: AsyncConnection, trip_id: str) -> dict[str, int]:
    """The version vector that the snapshot of a trip covers. Empty if there is none."""
    cursor = await connection.execute(
        "SELECT version_vector FROM snapshots WHERE trip_id = %s", [trip_id]
    )
    row = await cursor.fetchone()
    return {} if row is None else dict(row[0])


async def _is_snapshot_shorter(
    connection: AsyncConnection, trip_id: str, version_vector: Mapping[str, int]
) -> bool:
    """Whether a snapshot saves a replica enough operations to be worth starting again from."""
    cursor = await connection.execute(
        "SELECT version_vector, operation_count FROM snapshots WHERE trip_id = %s", [trip_id]
    )
    row = await cursor.fetchone()
    if row is None:
        return False
    covered, operation_count = row
    # Sequence numbers have no gaps, so they count the operations.
    lacking = sum(max(0, seq - version_vector.get(each, 0)) for each, seq in covered.items())
    return bool(lacking >= max(OPERATIONS_PER_SNAPSHOT, operation_count))
