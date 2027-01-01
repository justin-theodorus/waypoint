"""The sync protocol: one WebSocket per replica."""

import asyncio
import json
import logging
import time
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from dataclasses import asdict, dataclass
from typing import Annotated, Any, TypeGuard, cast
from urllib.parse import urlsplit

import psycopg
from fastapi import APIRouter, Cookie, Response, WebSocket, WebSocketDisconnect, status
from psycopg_pool import AsyncConnectionPool
from waypoint_core import (
    InvalidOperationError,
    Operation,
    OperationId,
    is_hex_id,
    operation_from_json,
    operation_to_json,
)

from waypoint_server.history import (
    Appended,
    Refusal,
    RefusedError,
    RejectedError,
    append_operations,
    count_lacking,
    find_missing_operations,
    newest_format,
    now_ms,
    read_operation,
)
from waypoint_server.members import Role, lock_role
from waypoint_server.metrics import CAUGHT_UP_OPERATIONS, CONNECTIONS, RECONNECTS, CatchUpReason
from waypoint_server.presence import Pointer, Presence, Target
from waypoint_server.rate_limit import ConnectionLimit, OperationPace, OperationPaces
from waypoint_server.rooms import (
    MAX_OPERATIONS_PER_MESSAGE,
    ClosingError,
    Connection,
    Rooms,
    malformed,
    no_access,
    signed_out,
)
from waypoint_server.sessions import SESSION_COOKIE, Session, find_session, lock_session
from waypoint_server.snapshots import CatchUp, SnapshotBuilder, read_catch_up
from waypoint_server.tracing import start_step, start_trace, trace_step
from waypoint_server.users import User

# Presence is only passed on, so a long made-up ID would go to everyone.
MAX_REPLICA_ID_LENGTH = 64

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Hello:
    trip_id: str
    # The user that the replica belongs to, if it says so.
    user_id: str | None
    version_vector: dict[str, int]
    format_version: int
    is_reconnect: bool


def sync_routes(
    postgres: AsyncConnectionPool,
    rooms: Rooms,
    snapshots: SnapshotBuilder,
    connections_per_second: int,
) -> APIRouter:
    router = APIRouter()
    limit = ConnectionLimit(connections_per_second)
    paces = OperationPaces()

    @router.websocket("/api/sync")
    async def sync(
        websocket: WebSocket,
        waypoint_session: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
    ) -> None:
        if not _is_from_own_site(websocket):
            await websocket.close()
            return
        if not limit.admits():
            # Before anything that costs more. The replica tries again later without a reason.
            await websocket.send_denial_response(
                Response(status_code=status.HTTP_503_SERVICE_UNAVAILABLE)
            )
            return
        # Accepted before the other checks, because a browser cannot read why it was refused.
        await websocket.accept()
        connection = Connection(websocket)
        with CONNECTIONS.track_inprogress():
            async with asyncio.TaskGroup() as tasks:
                tasks.create_task(connection.write())
                try:
                    session = await _authenticate(postgres, waypoint_session)
                    with _ending_with(session, connection), paces.of(session.user) as pace:
                        await _serve(connection, session, pace)
                except WebSocketDisconnect:
                    pass
                except ClosingError as error:
                    connection.send_error(error)
                except psycopg.Error as error:
                    logger.error("Postgres failed during sync: %r", error)
                finally:
                    connection.finish()

    async def _serve(connection: Connection, session: Session, pace: OperationPace) -> None:
        user = session.user
        hello = _read_hello(await connection.receive())
        trip_id = hello.trip_id
        connection.format_version = hello.format_version
        connection.session_hash = session.token_hash
        if hello.user_id not in (None, user.id):
            # Its operations are by the other user, so all of them would be rejected.
            raise ClosingError("signed_out", "Someone else has signed in.")
        try:
            async with connection.role_lock, postgres.connection() as database:
                async with database.transaction():
                    # Locked until the connection is in the room, where a later change finds it.
                    if not await lock_session(database, session.token_hash):
                        raise signed_out()
                    role = await lock_role(database, trip_id, user)
                    if role is None:
                        raise no_access()
                    # Before reading the operations, so that none falls between the two. One may
                    # come twice.
                    rooms.enter(trip_id, connection, user)
                if hello.is_reconnect:
                    RECONNECTS.inc()
                catch_up = await read_catch_up(
                    database, trip_id, hello.version_vector, hello.format_version
                )
                if not catch_up.needs_update:
                    reason = CatchUpReason.RECONNECT if hello.is_reconnect else CatchUpReason.OPEN
                    # Not how many are sent, which leaves out those inside a snapshot.
                    lacking = count_lacking(catch_up.version_vector, hello.version_vector)
                    CAUGHT_UP_OPERATIONS.labels(reason).inc(lacking)
                connection.role = role
                connection.told_vector = catch_up.version_vector
                connection.send_catch_up(_write_catch_up(catch_up, role))
                if catch_up.needs_update:
                    connection.ask_to_update()
            snapshots.note_opened(trip_id, catch_up)
            while not connection.is_finished:
                # Before reading, so that what is too fast waits in the network and not in memory.
                if seconds := pace.seconds_to_wait():
                    await connection.pause(seconds)
                message = await connection.receive()
                received_at = time.time()
                # It may still have a lot to read before the connection closes.
                if connection.is_finished:
                    break
                if message["type"] == "vector":
                    await _fill_gaps(connection, trip_id, user, _read_vector(message))
                elif message["type"] == "presence":
                    rooms.show_presence(trip_id, connection, user, _read_presence(message))
                else:
                    values = _read_ops(message)
                    pace.note(len(values))
                    async with pace.turn:
                        # The session may have expired while it waited.
                        if connection.is_finished:
                            break
                        with start_trace("accept operations", received_at, operations=len(values)):
                            await _accept(connection, trip_id, user, values, received_at)
        finally:
            rooms.leave(trip_id, connection)

    async def _fill_gaps(
        connection: Connection, trip_id: str, user: User, version_vector: dict[str, int]
    ) -> None:
        if not connection.may_ask_for_missing:
            return
        connection.may_ask_for_missing = False
        async with connection.role_lock, postgres.connection() as database:
            if await lock_role(database, trip_id, user) is None:
                raise no_access()
            missing = await find_missing_operations(database, trip_id, version_vector)
            if missing:
                text = json.dumps({"type": "ops", "ops": missing})
                connection.send_operations(text, newest_format(missing))
                if not connection.is_outdated:
                    CAUGHT_UP_OPERATIONS.labels(CatchUpReason.COMPARISON).inc(len(missing))

    async def _accept(
        connection: Connection,
        trip_id: str,
        user: User,
        values: list[object],
        received_at: float,
    ) -> None:
        with trace_step("check"):
            operations, refusal = _read_operations(values, user)
        try:
            with trace_step("persist"):
                async with postgres.connection() as database:
                    appended = await append_operations(database, trip_id, user, operations)
        except psycopg.Error:
            # They may be stored all the same. When the author sends them again they are no longer
            # new, so the others would never get them. Everyone has to catch up instead.
            rooms.close(trip_id)
            raise
        if appended.new:
            new = [operation_to_json(each) for each in appended.new]
            rooms.relay(trip_id, connection, new, received_at)
        _answer(connection, values, operations, appended, appended.refusal or refusal)
        snapshots.note_stored(trip_id, appended.trip_operation_count)

    return router


def _write_catch_up(catch_up: CatchUp, role: Role) -> str:
    text = json.dumps(
        {
            "type": "catchup",
            "role": role,
            "ops": catch_up.operations,
            # Which of its own operations the replica does not have to send again.
            "version_vector": catch_up.version_vector,
            "server_time": now_ms(),
            # A server of an earlier version ends the connection when it is told of presence.
            "takes_presence": True,
        }
    )
    if catch_up.snapshot is None:
        return text
    # Put in as text, because parsing a long one would hold up everyone else.
    return f'{{"snapshot": {catch_up.snapshot}, {text[1:]}'


def _answer(
    connection: Connection,
    values: list[object],
    operations: list[Operation],
    appended: Appended,
    refusal: Refusal | None,
) -> None:
    stored = operations[: appended.stored_count]
    if stored:
        connection.send(
            {"type": "ack", "op_ids": [asdict(each.id) for each in stored]},
            start_step("acknowledge"),
        )
    if isinstance(refusal, RefusedError):
        logger.warning("Refused an operation, so a replica is faulty: %s", refusal)
    if refusal:
        # A reason and not a code of its own, at which an app that does not know it would give up.
        code, reason = (
            ("rejected", refusal.reason)
            if isinstance(refusal, RejectedError)
            else ("refused", None)
        )
        connection.send(
            {
                "type": "error",
                "code": code,
                **({"reason": reason} if reason else {}),
                "message": str(refusal),
                "op_ids": _readable_ids(values[appended.stored_count :]),
            }
        )


def _is_from_own_site(websocket: WebSocket) -> bool:
    """Whether our own page, or something other than a browser, opened the connection.

    The browser sends the session cookie for any page of the same site, whatever its port.
    """
    origin = websocket.headers.get("origin")
    return origin is None or urlsplit(origin).netloc == websocket.headers.get("host")


async def _authenticate(postgres: AsyncConnectionPool, token: str | None) -> Session:
    if token:
        async with postgres.connection() as database:
            if session := await find_session(database, token):
                return session
    raise signed_out()


@contextmanager
def _ending_with(session: Session, connection: Connection) -> Iterator[None]:
    """Close the connection once the session expires, without interrupting what it is storing."""

    def end() -> None:
        connection.send_error(ClosingError("signed_out", "Your sign-in has expired."))
        connection.finish()

    timer = asyncio.get_running_loop().call_later(session.seconds_left, end)
    try:
        yield
    finally:
        timer.cancel()


def _read_hello(message: dict[str, Any]) -> Hello:
    trip_id, user_id = message.get("trip_id"), message.get("user_id")
    format_version = message.get("format_version")
    is_reconnect = message.get("is_reconnect", False)
    if (
        message["type"] != "hello"
        or not isinstance(trip_id, str)
        or not is_hex_id(trip_id)
        or not isinstance(user_id, str | None)
        or type(format_version) is not int
        or format_version < 1
        or not isinstance(is_reconnect, bool)
    ):
        raise malformed("The first message must be a valid hello.")
    return Hello(trip_id, user_id, _read_vector(message), format_version, is_reconnect)


def _read_vector(message: dict[str, Any]) -> dict[str, int]:
    vector = message.get("version_vector")
    if not isinstance(vector, dict):
        raise malformed("The message has no version vector.")
    try:
        for replica_id, seq in vector.items():
            OperationId(replica_id, seq)
    except InvalidOperationError as error:
        raise malformed(f"The version vector is not valid: {error}.") from error
    return vector


def _read_presence(message: dict[str, Any]) -> Presence:
    place, dragging = _read_target(message.get("place")), _read_target(message.get("dragging"))
    pointer = message.get("pointer")
    if pointer is None:
        return Presence(place, dragging, None)
    if not isinstance(pointer, dict) or place is None:
        raise malformed("The pointer must be on a day or a stop.")
    x, y = pointer.get("x"), pointer.get("y")
    if not _is_part(x) or not _is_part(y):
        raise malformed("The pointer must be given in parts of the day or stop.")
    return Presence(place, dragging, Pointer(x, y))


def _is_part(value: object) -> TypeGuard[float]:
    return type(value) in (int, float) and 0 <= cast(float, value) <= 1


def _read_target(value: object) -> Target | None:
    if value is None:
        return None
    kind, named = (value.get("type"), value.get("id")) if isinstance(value, dict) else (None, None)
    if kind in ("day", "stop") and isinstance(named, dict):
        with suppress(InvalidOperationError):
            operation_id = OperationId(named.get("replica_id", ""), named.get("seq", 0))
            if len(operation_id.replica_id) <= MAX_REPLICA_ID_LENGTH:
                return Target(kind, asdict(operation_id))
    raise malformed("Someone can only be on a day or a stop.")


def _read_ops(message: dict[str, Any]) -> list[object]:
    values = message.get("ops")
    if message["type"] != "ops" or not isinstance(values, list):
        raise malformed("Only operations, a version vector or presence can follow.")
    if len(values) > MAX_OPERATIONS_PER_MESSAGE:
        raise malformed("There are too many operations in one message.")
    return values


def _read_operations(values: list[object], author: User) -> tuple[list[Operation], Refusal | None]:
    """The operations before the first bad one, and what is wrong with that."""
    operations: list[Operation] = []
    received_ms = now_ms()
    for value in values:
        try:
            operations.append(read_operation(value, author, received_ms))
        except (RejectedError, RefusedError) as refusal:
            return operations, refusal
    return operations, None


def _readable_ids(values: list[object]) -> list[dict[str, Any]]:
    ids = []
    for value in values:
        with suppress(InvalidOperationError):
            ids.append(asdict(operation_from_json(value).id))
    return ids
