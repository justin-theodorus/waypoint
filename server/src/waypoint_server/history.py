"""The operations of each trip. They are checked, kept forever and never merged here."""

import json
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, LiteralString

from psycopg import AsyncConnection, Rollback
from psycopg.sql import SQL, Identifier
from psycopg.types.json import Jsonb
from waypoint_core import (
    MAX_CLOCK_LEAD_MS,
    InvalidOperationError,
    Operation,
    OperationId,
    operation_from_json,
    operation_to_json,
)

from waypoint_server.members import lock_editing_right
from waypoint_server.users import ID_LENGTH, User

# Enough for the longest notes that the app allows, whatever the characters.
MAX_OPERATION_BYTES = 32 * 1024
OPERATIONS_PER_PAGE = 50
# What a trip can have, because every one of them is kept and has to be opened (ADR 0034). The board
# stops earlier, at MAX_OPERATIONS in board/src/limits.ts.
MAX_TRIP_OPERATIONS = 25_000
# From here on, operations are added to a trip one transaction at a time. What is being stored at
# the same moment must fit between the two, which is 125 full messages.
NEARLY_FULL_OPERATIONS = MAX_TRIP_OPERATIONS // 2
# Postgres ends a transaction that adds operations once its server has sent nothing for this long.
# Otherwise a server that lost its network would keep everyone else from adding to the trip.
STALLED_AFTER_MS = 10_000

# For a request that is not for a page. An older board may have loaded more than this.
MAX_UNPAGED_OPERATIONS = 100

# What the core compares to decide which value wins (ADR 0030), as the index operations_history has
# it. The core compares replica IDs as text, whatever the collation of the database.
_ORDER: tuple[LiteralString, ...] = (
    "(operation #>> '{timestamp,wall_ms}')::bigint",
    "(operation #>> '{timestamp,counter}')::bigint",
    'replica_id COLLATE "C"',
    "seq",
)
_PRECEDENCE = ", ".join(_ORDER)
_NEWEST_FIRST = ", ".join([each + " DESC" for each in _ORDER])
_IS_OLDER: LiteralString = f"AND ({_PRECEDENCE}) < (%s, %s, %s, %s)"
_IS_NEWER: LiteralString = f"AND ({_PRECEDENCE}) > (%s, %s, %s, %s)"

type Precedence = tuple[int, int, str, int]


class RejectedError(Exception):
    """The author may not make this operation on this trip now."""

    # What the app is told besides the code, if it can say more than that.
    reason: str | None = None


class TripFullError(RejectedError):
    """Nobody can make another operation. An app that does not know the reason can go on."""

    reason = "trip_full"

    def __init__(self) -> None:
        super().__init__("The trip is full.")


class RefusedError(Exception):
    """No working replica sends this operation."""


type Refusal = RejectedError | RefusedError


@dataclass(frozen=True)
class Appended:
    # How many of the operations are stored now, counting from the first.
    stored_count: int
    # Those of them that were not stored before.
    new: list[Operation]
    # Why the next one was not stored.
    refusal: Refusal | None
    # How many operations the trip has now. 0 if none were looked at.
    trip_operation_count: int = 0


def now_ms() -> int:
    """The wall clock, as operations write it."""
    return time.time_ns() // 1_000_000


def read_operation(value: object, author: User, received_ms: int) -> Operation:
    """Check everything about an operation that does not depend on the trip, or raise a Refusal."""
    try:
        operation = operation_from_json(value)
    except InvalidOperationError as error:
        raise RefusedError(f"The operation is not valid: {error}.") from error
    if operation.author != author.id:
        raise RejectedError("The operation has another author.")
    if len(operation.id.replica_id) != ID_LENGTH:
        raise RefusedError("The replica ID has the wrong length.")
    text = json.dumps(operation_to_json(operation), ensure_ascii=False)
    if len(text.encode()) > MAX_OPERATION_BYTES:
        raise RefusedError("The operation is too large.")
    if operation.timestamp.wall_ms > received_ms + MAX_CLOCK_LEAD_MS:
        raise RefusedError("The operation is from the future.")
    return operation


async def append_operations(
    connection: AsyncConnection, trip_id: str, author: User, operations: Sequence[Operation]
) -> Appended:
    """Store operations that one replica made, up to the first that cannot be (ADR 0012).

    They are durable once this returns. One that is already stored stays as it is.
    """
    if not operations:
        return Appended(0, [], None)
    appended = await _append(connection, trip_id, author, operations, is_alone=False)
    if appended is None:
        appended = await _append(connection, trip_id, author, operations, is_alone=True)
        assert appended is not None
    return appended


async def _append(
    connection: AsyncConnection,
    trip_id: str,
    author: User,
    operations: Sequence[Operation],
    *,
    is_alone: bool,
) -> Appended | None:
    """Returns None, and stores nothing, if this has to be alone to keep the trip in its limit.

    Always being alone would make everyone on a busy trip wait for each other.
    """
    replica_id = operations[0].id.replica_id
    async with connection.transaction() as transaction:
        await _lock_size(connection, trip_id, is_alone=is_alone)
        await _lock_replica(connection, trip_id, replica_id)
        may_edit = await lock_editing_right(connection, trip_id, author)
        owner = await _find_replica_owner(connection, trip_id, replica_id)
        if owner not in (None, author.id):
            return Appended(0, [], RejectedError("The replica belongs to someone else."))
        vector = await read_version_vector(connection, trip_id)
        count = count_operations(vector)
        # Nobody has to wait for those who add nothing, such as a viewer who tries again and again.
        last_seq = vector.get(replica_id, 0)
        adding = sum(operation.id.seq > last_seq for operation in operations) if may_edit else 0
        if not is_alone and adding and count + adding > NEARLY_FULL_OPERATIONS:
            # This also gives up the lock, which could not become the other kind without a deadlock.
            raise Rollback(transaction)

        new: list[Operation] = []
        refusal: Refusal | None = None
        stored_count = 0
        for operation in operations:
            if operation.id.replica_id != replica_id:
                refusal = RefusedError("Operations of several replicas cannot be sent together.")
                break
            if operation.id.seq > vector.get(replica_id, 0):
                has_room = count + len(new) < MAX_TRIP_OPERATIONS
                refusal = _refuse_new(operation, vector, may_edit=may_edit, has_room=has_room)
                if refusal:
                    break
                new.append(operation)
                vector[replica_id] = operation.id.seq
            stored_count += 1
        if new:
            await _insert(connection, trip_id, author, new)
        return Appended(stored_count, new, refusal, count + len(new))
    return None


async def read_version_vector(connection: AsyncConnection, trip_id: str) -> dict[str, int]:
    """The last sequence number stored from each replica."""
    cursor = await connection.execute(
        "SELECT replica_id, last_seq FROM replicas WHERE trip_id = %s", [trip_id]
    )
    return dict(await cursor.fetchall())


async def read_version_vectors(
    connection: AsyncConnection, trip_ids: Sequence[str]
) -> dict[str, dict[str, int]]:
    """The version vector of each of these trips that has operations."""
    cursor = await connection.execute(
        """
        SELECT trip_id, jsonb_object_agg(replica_id, last_seq) FROM replicas
        WHERE trip_id = ANY(%s) GROUP BY trip_id
        """,
        [trip_ids],
    )
    return dict(await cursor.fetchall())


def count_operations(version_vector: Mapping[str, int]) -> int:
    """How many operations a version vector covers. Sequence numbers have no gaps."""
    return sum(version_vector.values())


def count_lacking(stored: Mapping[str, int], held: Mapping[str, int]) -> int:
    """How many of the operations that the first version vector covers the second does not."""
    return sum(max(0, seq - held.get(each, 0)) for each, seq in stored.items())


async def read_log_size(connection: AsyncConnection) -> tuple[int, int]:
    """How many operations are stored, of all trips, and their bytes on disk with indexes."""
    # Not count(*), which would read every operation.
    cursor = await connection.execute(
        """
        SELECT coalesce(sum(last_seq), 0)::bigint, pg_total_relation_size('operations')
        FROM replicas
        """
    )
    row = await cursor.fetchone()
    assert row is not None
    return row[0], row[1]


async def find_missing_operations(
    connection: AsyncConnection, trip_id: str, version_vector: Mapping[str, int]
) -> list[dict[str, Any]]:
    """The operations that a replica with this version vector lacks, in an order to apply."""
    cursor = await connection.execute(
        """
        SELECT operation
        FROM replicas
        LEFT JOIN jsonb_each_text(%s) AS known (replica_id, seq) USING (replica_id)
        JOIN operations USING (trip_id, replica_id)
        WHERE trip_id = %s
          AND last_seq > coalesce(known.seq::bigint, 0)
          AND operations.seq > coalesce(known.seq::bigint, 0)
        ORDER BY position
        """,
        [Jsonb(dict(version_vector)), trip_id],
    )
    return [operation for (operation,) in await cursor.fetchall()]


def newest_format(operations: Sequence[Mapping[str, Any]]) -> int:
    """The newest format of these operations, which an app must know to read them all."""
    return max((operation["format_version"] for operation in operations), default=1)


@dataclass(frozen=True)
class HistoryPage:
    # Newest first.
    operations: list[dict[str, object]]
    has_older: bool


async def read_newest_page(connection: AsyncConnection, trip_id: str) -> HistoryPage:
    return _page_of(await _read_newest_first(connection, trip_id, "", [], OPERATIONS_PER_PAGE + 1))


async def read_page_before(
    connection: AsyncConnection, trip_id: str, newer: OperationId
) -> HistoryPage:
    """The operations that come just before this one. Empty if the trip does not have it."""
    found = await _find(connection, trip_id, newer)
    if found is None:
        return HistoryPage([], has_older=False)
    _, precedence = found
    return _page_of(
        await _read_newest_first(
            connection, trip_id, _IS_OLDER, precedence, OPERATIONS_PER_PAGE + 1
        )
    )


async def read_page_back_to(
    connection: AsyncConnection, trip_id: str, oldest: OperationId
) -> HistoryPage:
    """This operation and the newer ones, or only the newest of those if there are many.

    It comes last in any case, because a board of an earlier version goes on from the last one.
    """
    found = await _find(connection, trip_id, oldest)
    if found is None:
        return HistoryPage([], has_older=False)
    operation, precedence = found
    newer = await _read_newest_first(
        connection, trip_id, _IS_NEWER, precedence, MAX_UNPAGED_OPERATIONS
    )
    older = await _read_newest_first(connection, trip_id, _IS_OLDER, precedence, 1)
    return HistoryPage([*newer, operation], has_older=bool(older))


async def read_missing(
    connection: AsyncConnection,
    trip_id: str,
    stored: Mapping[str, int],
    held: Mapping[str, int],
) -> list[dict[str, object]]:
    """Some of what the first version vector covers and the second does not.

    Those of one replica are the next ones after what is held, so the rest can be asked for later.
    """
    # Exactly those rows, so that it never matters how long the trip is.
    wanted: list[tuple[str, int, int]] = []
    room = MAX_UNPAGED_OPERATIONS
    for replica_id, last in stored.items():
        first = held.get(replica_id, 0) + 1
        if room and first <= last:
            count = min(room, last - first + 1)
            wanted.append((replica_id, first, first + count - 1))
            room -= count
    cursor = await connection.execute(
        """
        SELECT operation
        FROM unnest(%s::text[], %s::bigint[], %s::bigint[]) AS wanted (replica_id, first, last)
        CROSS JOIN LATERAL (
          SELECT operation FROM operations
          WHERE trip_id = %s AND operations.replica_id = wanted.replica_id
            AND seq BETWEEN first AND last
          -- Keeps Postgres from reading the whole trip once and comparing it with what is wanted.
          ORDER BY seq LIMIT %s
        ) AS found
        """,
        [
            *([each[column] for each in wanted] for column in range(3)),
            trip_id,
            MAX_UNPAGED_OPERATIONS,
        ],
    )
    return [operation for (operation,) in await cursor.fetchall()]


def _page_of(operations: list[dict[str, object]]) -> HistoryPage:
    """A page from one operation more than fits, if there are that many."""
    return HistoryPage(operations[:OPERATIONS_PER_PAGE], len(operations) > OPERATIONS_PER_PAGE)


async def _read_newest_first(
    connection: AsyncConnection,
    trip_id: str,
    condition: LiteralString,
    compared_with: Sequence[object],
    limit: int,
) -> list[dict[str, object]]:
    # Where most trips are short, Postgres expects that of a long one too, and would rather sort
    # all of it than follow the index. This lasts until the transaction ends.
    await connection.execute("SET LOCAL enable_sort = off")
    cursor = await connection.execute(
        f"""
        SELECT operation FROM operations
        WHERE trip_id = %s {condition} ORDER BY {_NEWEST_FIRST} LIMIT %s
        """,
        [trip_id, *compared_with, limit],
    )
    return [operation for (operation,) in await cursor.fetchall()]


async def _find(
    connection: AsyncConnection, trip_id: str, operation_id: OperationId
) -> tuple[dict[str, object], Precedence] | None:
    # On its own, because a comparison with a subquery cannot use the index.
    cursor = await connection.execute(
        f"""
        SELECT operation, {_PRECEDENCE} FROM operations
        WHERE trip_id = %s AND replica_id = %s AND seq = %s
        """,
        [trip_id, operation_id.replica_id, operation_id.seq],
    )
    row = await cursor.fetchone()
    return None if row is None else (row[0], row[1:])


async def _lock_size(connection: AsyncConnection, trip_id: str, *, is_alone: bool) -> None:
    """Wait for whoever is alone in adding operations to the trip, or for everyone who adds some."""
    lock = "pg_advisory_xact_lock" if is_alone else "pg_advisory_xact_lock_shared"
    await connection.execute(
        SQL("""
            SELECT
              set_config('idle_in_transaction_session_timeout', %s, true),
              {}(hashtextextended(%s, 0))
        """).format(Identifier(lock)),
        [str(STALLED_AFTER_MS), f"{trip_id} size"],
    )


async def _lock_replica(connection: AsyncConnection, trip_id: str, replica_id: str) -> None:
    """Let one transaction at a time add operations of a replica, also of one not stored yet."""
    await connection.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"{trip_id} {replica_id}"]
    )


async def _find_replica_owner(
    connection: AsyncConnection, trip_id: str, replica_id: str
) -> str | None:
    cursor = await connection.execute(
        "SELECT user_id FROM replicas WHERE trip_id = %s AND replica_id = %s",
        [trip_id, replica_id],
    )
    row = await cursor.fetchone()
    return None if row is None else str(row[0])


def _refuse_new(
    operation: Operation, vector: Mapping[str, int], *, may_edit: bool, has_room: bool
) -> Refusal | None:
    if not may_edit:
        return RejectedError("You cannot change this trip.")
    # Before what it depends on, which may have been rejected for this in an earlier message.
    if not has_room:
        return TripFullError()
    if _lacks_earlier_operations(operation, vector):
        return RefusedError("Operations that this one depends on are missing.")
    return None


def _lacks_earlier_operations(operation: Operation, vector: Mapping[str, int]) -> bool:
    replica_id, seq = operation.id.replica_id, operation.id.seq
    needed = [*operation.change.references]
    if seq > 1:
        needed.append(OperationId(replica_id, seq - 1))
    return any(each.seq > vector.get(each.replica_id, 0) for each in needed)


async def _insert(
    connection: AsyncConnection, trip_id: str, author: User, operations: Sequence[Operation]
) -> None:
    last = operations[-1].id
    await connection.execute(
        """
        INSERT INTO replicas (trip_id, replica_id, user_id, last_seq) VALUES (%s, %s, %s, %s)
        ON CONFLICT (trip_id, replica_id) DO UPDATE SET last_seq = excluded.last_seq
        """,
        [trip_id, last.replica_id, author.id, last.seq],
    )
    async with connection.cursor() as cursor:
        await cursor.executemany(
            """
            INSERT INTO operations (trip_id, replica_id, seq, operation) VALUES (%s, %s, %s, %s)
            """,
            [
                [trip_id, each.id.replica_id, each.id.seq, Jsonb(operation_to_json(each))]
                for each in operations
            ],
        )
