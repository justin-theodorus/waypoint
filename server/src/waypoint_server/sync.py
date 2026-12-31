"""The sync protocol: one WebSocket per replica, and one room per trip."""

import asyncio
import json
import logging
from collections.abc import Mapping, Sequence
from contextlib import suppress
from dataclasses import asdict
from typing import Annotated, Any
from urllib.parse import urlsplit

import psycopg
from fastapi import APIRouter, Cookie, WebSocket, WebSocketDisconnect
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
    MAX_OPERATION_BYTES,
    Appended,
    Refusal,
    RefusedError,
    RejectedError,
    append_operations,
    count_operations,
    now_ms,
    read_operation,
)
from waypoint_server.members import Role, lock_role
from waypoint_server.sessions import SESSION_COOKIE, find_user_by_session
from waypoint_server.snapshots import CatchUp, SnapshotBuilder, read_catch_up
from waypoint_server.users import User

MAX_OPERATIONS_PER_MESSAGE = 100
MAX_MESSAGE_LENGTH = MAX_OPERATIONS_PER_MESSAGE * MAX_OPERATION_BYTES
# The same for both, so that nobody can find out which trips exist.
NO_ACCESS = "This trip does not exist, or you are not a member of it."

logger = logging.getLogger(__name__)


class ClosingError(Exception):
    """Ends the connection, after telling the replica why."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class Connection:
    """Sends in the background, so that a slow replica does not hold up the others."""

    def __init__(self, websocket: WebSocket) -> None:
        self._websocket = websocket
        self._outbox = asyncio.Queue[str]()
        # What the replica was last told. Read and sent under the lock, so that the last role that
        # it hears is the current one.
        self.role: Role | None = None
        self.role_lock = asyncio.Lock()

    def send(self, message: Mapping[str, object]) -> None:
        self.send_text(json.dumps(message))

    def send_text(self, text: str) -> None:
        # Once the connection is closing, the replica gets this when it comes back.
        with suppress(asyncio.QueueShutDown):
            self._outbox.put_nowait(text)

    def send_error(self, error: ClosingError) -> None:
        self.send({"type": "error", "code": error.code, "message": str(error)})

    async def receive(self) -> dict[str, Any]:
        """The next message, which has a type. Raises WebSocketDisconnect when there is none."""
        try:
            text = await self._websocket.receive_text()
        except KeyError as error:
            raise _malformed("Messages must be text.") from error
        if len(text) > MAX_MESSAGE_LENGTH:
            raise _malformed("The message is too large.")
        try:
            message = json.loads(text)
        except (ValueError, RecursionError) as error:
            raise _malformed("The message is not valid JSON.") from error
        if not isinstance(message, dict) or not isinstance(message.get("type"), str):
            raise _malformed("The message has no type.")
        return message

    def finish(self) -> None:
        """Send what is left, then close."""
        self._outbox.shutdown()

    async def write(self) -> None:
        # A replica that is gone shows in receive, which ends the connection.
        with suppress(WebSocketDisconnect):
            with suppress(asyncio.QueueShutDown):
                while True:
                    await self._websocket.send_text(await self._outbox.get())
            await self._websocket.close()


class Rooms:
    """The connections of each trip on this server, and the user behind each."""

    def __init__(self, postgres: AsyncConnectionPool) -> None:
        self._postgres = postgres
        self._rooms: dict[str, dict[Connection, User]] = {}

    def enter(self, trip_id: str, connection: Connection, user: User) -> None:
        self._rooms.setdefault(trip_id, {})[connection] = user

    def leave(self, trip_id: str, connection: Connection) -> None:
        room = self._rooms.get(trip_id, {})
        room.pop(connection, None)
        if not room:
            self._rooms.pop(trip_id, None)

    def close(self, trip_id: str) -> None:
        for connection in self._rooms[trip_id]:
            connection.finish()

    def relay(self, trip_id: str, sender: Connection, operations: Sequence[Operation]) -> None:
        others = self._rooms[trip_id].keys() - {sender}
        if not others or not operations:
            return
        text = json.dumps({"type": "ops", "ops": [operation_to_json(each) for each in operations]})
        for connection in others:
            connection.send_text(text)

    async def recheck_access(self, trip_id: str, user_id: str) -> None:
        """Apply a changed role or a removal to the user's open connections (ADR 0014).

        Call it after the change is committed.
        """
        room = self._rooms.get(trip_id, {})
        connections = [(each, user) for each, user in room.items() if user.id == user_id]
        for connection, user in connections:
            try:
                await self._recheck(trip_id, connection, user)
            except psycopg.Error as error:
                logger.error("Postgres failed while checking access again: %r", error)
                # Access is checked when the replica comes back.
                connection.finish()

    async def _recheck(self, trip_id: str, connection: Connection, user: User) -> None:
        async with connection.role_lock:
            async with self._postgres.connection() as database:
                role = await lock_role(database, trip_id, user)
            if role is None:
                connection.send_error(_no_access())
                connection.finish()
            elif role != connection.role:
                connection.role = role
                connection.send({"type": "role", "role": role})


def sync_routes(
    postgres: AsyncConnectionPool, rooms: Rooms, snapshots: SnapshotBuilder
) -> APIRouter:
    router = APIRouter()

    @router.websocket("/api/sync")
    async def sync(
        websocket: WebSocket,
        waypoint_session: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
    ) -> None:
        if not _is_from_own_site(websocket):
            await websocket.close()
            return
        # Accepted before the other checks, because a browser cannot read why it was refused.
        await websocket.accept()
        connection = Connection(websocket)
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(connection.write())
            try:
                user = await _authenticate(postgres, waypoint_session)
                await _serve(connection, user)
            except WebSocketDisconnect:
                pass
            except ClosingError as error:
                connection.send_error(error)
            except psycopg.Error as error:
                logger.error("Postgres failed during sync: %r", error)
            finally:
                connection.finish()

    async def _serve(connection: Connection, user: User) -> None:
        trip_id, user_id, version_vector = _read_hello(await connection.receive())
        if user_id not in (None, user.id):
            # Its operations are by the other user, so all of them would be rejected.
            raise ClosingError("signed_out", "Someone else has signed in.")
        try:
            async with connection.role_lock, postgres.connection() as database:
                async with database.transaction():
                    # Locked until the connection is in the room, where a later change finds it.
                    role = await lock_role(database, trip_id, user)
                    if role is None:
                        raise _no_access()
                    # Before reading the operations, so that none falls between the two. One may
                    # come twice.
                    rooms.enter(trip_id, connection, user)
                catch_up = await read_catch_up(database, trip_id, version_vector)
                connection.role = role
                connection.send_text(_write_catch_up(catch_up, role))
            snapshots.note_stored(trip_id, count_operations(catch_up.version_vector))
            while True:
                values = _read_ops(await connection.receive())
                await _accept(connection, trip_id, user, values)
        finally:
            rooms.leave(trip_id, connection)

    async def _accept(
        connection: Connection, trip_id: str, user: User, values: list[object]
    ) -> None:
        operations, refusal = _read_operations(values, user)
        try:
            async with postgres.connection() as database:
                appended = await append_operations(database, trip_id, user, operations)
        except psycopg.Error:
            # They may be stored all the same. When the author sends them again they are no longer
            # new, so the others would never get them. Everyone has to catch up instead.
            rooms.close(trip_id)
            raise
        rooms.relay(trip_id, connection, appended.new)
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
        connection.send({"type": "ack", "op_ids": [asdict(each.id) for each in stored]})
    if isinstance(refusal, RefusedError):
        logger.warning("Refused an operation, so a replica is faulty: %s", refusal)
    if refusal:
        connection.send(
            {
                "type": "error",
                "code": "rejected" if isinstance(refusal, RejectedError) else "refused",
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


async def _authenticate(postgres: AsyncConnectionPool, session: str | None) -> User:
    if session:
        async with postgres.connection() as database:
            if user := await find_user_by_session(database, session):
                return user
    raise ClosingError("signed_out", "Sign in first.")


def _read_hello(message: dict[str, Any]) -> tuple[str, str | None, dict[str, int]]:
    """The trip, the user that the replica belongs to if it says so, and its version vector."""
    trip_id, vector = message.get("trip_id"), message.get("version_vector")
    user_id = message.get("user_id")
    if (
        message["type"] != "hello"
        or not isinstance(trip_id, str)
        or not is_hex_id(trip_id)
        or not isinstance(user_id, str | None)
        or not isinstance(vector, dict)
        or type(message.get("format_version")) is not int
    ):
        raise _malformed("The first message must be a valid hello.")
    try:
        for replica_id, seq in vector.items():
            OperationId(replica_id, seq)
    except InvalidOperationError as error:
        raise _malformed(f"The version vector is not valid: {error}.") from error
    return trip_id, user_id, vector


def _read_ops(message: dict[str, Any]) -> list[object]:
    values = message.get("ops")
    if message["type"] != "ops" or not isinstance(values, list):
        raise _malformed("Only a list of operations can follow.")
    if len(values) > MAX_OPERATIONS_PER_MESSAGE:
        raise _malformed("There are too many operations in one message.")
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


def _malformed(message: str) -> ClosingError:
    return ClosingError("malformed", message)


def _no_access() -> ClosingError:
    return ClosingError("no_access", NO_ACCESS)
