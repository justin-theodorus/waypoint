"""The open connections of this server, in one room per trip."""

import asyncio
import json
import logging
from collections.abc import Mapping, Sequence
from contextlib import suppress
from typing import Any

import psycopg
from fastapi import WebSocket, WebSocketDisconnect
from psycopg_pool import AsyncConnectionPool
from waypoint_core import Operation, operation_to_json

from waypoint_server.history import MAX_OPERATION_BYTES
from waypoint_server.members import Role, lock_role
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


def malformed(message: str) -> ClosingError:
    return ClosingError("malformed", message)


def no_access() -> ClosingError:
    return ClosingError("no_access", NO_ACCESS)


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
            raise malformed("Messages must be text.") from error
        if len(text) > MAX_MESSAGE_LENGTH:
            raise malformed("The message is too large.")
        try:
            message = json.loads(text)
        except (ValueError, RecursionError) as error:
            raise malformed("The message is not valid JSON.") from error
        if not isinstance(message, dict) or not isinstance(message.get("type"), str):
            raise malformed("The message has no type.")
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
                connection.send_error(no_access())
                connection.finish()
            elif role != connection.role:
                connection.role = role
                connection.send({"type": "role", "role": role})
