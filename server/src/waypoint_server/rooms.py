"""The open connections of this server, in one room per trip."""

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

import psycopg
from fastapi import WebSocket, WebSocketDisconnect
from opentelemetry.trace import INVALID_SPAN, Span
from psycopg_pool import AsyncConnectionPool
from starlette.websockets import WebSocketDisconnected
from waypoint_core import FORMAT_VERSION

from waypoint_server.history import (
    MAX_OPERATION_BYTES,
    newest_format,
    now_ms,
    read_version_vectors,
)
from waypoint_server.members import Role, find_roles, lock_role
from waypoint_server.metrics import ROOMS, Propagation, PropagationPath
from waypoint_server.presence import (
    People,
    Presence,
    PresenceNews,
    PresenceRelay,
)
from waypoint_server.server_link import CHANNEL, LATEST_CHANNEL, ServerLink
from waypoint_server.sessions import find_ended_sessions
from waypoint_server.tracing import continue_trace, start_step
from waypoint_server.users import User
from waypoint_server.websocket_protocol import cut_off_after, pause

MAX_OPERATIONS_PER_MESSAGE = 100
COMPARE_TIMEOUT_SECONDS = 30
# Enough for every device someone has. Otherwise one member could make a trip costly to relay.
MAX_PER_USER = 10
# With some room for what is around each operation.
MAX_MESSAGE_BYTES = MAX_OPERATIONS_PER_MESSAGE * (MAX_OPERATION_BYTES + 1024)
# What may wait for one replica, in characters. Thousands of ordinary operations.
MAX_WAITING_LENGTH = 1024 * 1024
CLOSE_TIMEOUT_SECONDS = 5
# The load test counts this in the logs.
READS_TOO_SLOWLY = "Closed a connection because its replica reads too slowly"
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


def signed_out() -> ClosingError:
    return ClosingError("signed_out", "Sign in first.")


@dataclass(frozen=True)
class Outgoing:
    text: str
    propagation: Propagation | None
    span: Span
    # How much of MAX_WAITING_LENGTH it takes up.
    counted_length: int


class Connection:
    """Sends in the background, so that a slow replica does not hold up the others."""

    def __init__(self, websocket: WebSocket) -> None:
        self._websocket = websocket
        # None is for whatever is the latest presence when it is its turn.
        self._outbox = asyncio.Queue[Outgoing | None]()
        self._waiting_length = 0
        self.id = uuid4().hex
        # Of the session that it was opened with, and known before it is in a room.
        self.session_hash = b""
        # None unless a page shows the trip and says so. Only then the replica hears of others.
        self.presence: Presence | None = None
        self.heard_at = 0.0
        self.moved_at_ms = 0
        self._news = PresenceNews(self.id)
        self._is_news_waiting = False
        # What the replica was last told. Read and sent under the lock, so that the last role that
        # it hears is the current one.
        self.role: Role | None = None
        self.role_lock = asyncio.Lock()
        # The version vector that the replica was last told.
        self.told_vector: Mapping[str, int] = {}
        # Once each time it is told, because an answer can be the whole history.
        self.may_ask_for_missing = False
        self.is_finished = False
        # The newest operation format that the app can read.
        self.format_version = FORMAT_VERSION
        self.is_outdated = False

    def send(self, message: Mapping[str, object], span: Span = INVALID_SPAN) -> None:
        self.send_text(json.dumps(message), span=span)

    def send_text(
        self, text: str, propagation: Propagation | None = None, span: Span = INVALID_SPAN
    ) -> None:
        """Send this once the replica has taken what is before it.

        If too much is waiting, close the connection instead. The replica gets what it missed when
        it comes back. The span ends once this is sent. If it never is, it stays out of the trace.
        """
        if (
            not self.is_finished
            and self._waiting_length
            and self._waiting_length + len(text) > MAX_WAITING_LENGTH
        ):
            logger.warning(READS_TOO_SLOWLY)
            self.finish()
            self._outbox.shutdown(immediate=True)
        self._put(Outgoing(text, propagation, span, len(text)))

    def send_catch_up(self, text: str) -> None:
        """Send what the replica lacks of the trip, however much that is.

        It comes only once, and a trip that is over the bound could otherwise never be opened.
        """
        self._put(Outgoing(text, None, INVALID_SPAN, 0))

    def _put(self, outgoing: Outgoing) -> None:
        # Once the connection is closing, the replica gets this when it comes back.
        if not self.is_finished:
            self._outbox.put_nowait(outgoing)
            self._waiting_length += outgoing.counted_length

    def send_operations(
        self,
        text: str,
        format_version: int,
        propagation: Propagation | None = None,
        span: Span = INVALID_SPAN,
    ) -> None:
        """Send a message with operations, the newest of which has this format."""
        if format_version > self.format_version:
            self.ask_to_update()
        elif not self.is_outdated:
            self.send_text(text, propagation, span)

    def ask_to_update(self) -> None:
        """Say that the app cannot read everything on the trip, and send it no more operations.

        Later ones may depend on those it cannot read. What it makes itself is still accepted
        (ADR 0024).
        """
        if not self.is_outdated:
            self.is_outdated = True
            text = "This trip has changes that need a newer version of the app."
            self.send({"type": "error", "code": "update_needed", "message": text})

    def show_people(self, people: People) -> None:
        self._news.show(people)
        self._send_news()

    def check_presence(self) -> None:
        """Ask for the presence again, because a browser slows down the timers of hidden pages."""
        self._news.check()
        self._send_news()

    def _send_news(self) -> None:
        # One at a time, so it needs no part of MAX_WAITING_LENGTH.
        if not self._is_news_waiting and not self.is_finished:
            self._outbox.put_nowait(None)
            self._is_news_waiting = True

    def tell_stored(self, version_vector: Mapping[str, int]) -> None:
        """Say what is stored, so that a replica that lacks some of it asks for that."""
        if self.is_outdated:
            return
        if version_vector != self.told_vector:
            self.told_vector = version_vector
            self.may_ask_for_missing = True
            self.send({"type": "vector", "version_vector": version_vector})

    def send_error(self, error: ClosingError) -> None:
        self.send({"type": "error", "code": error.code, "message": str(error)})

    def end_session(self) -> None:
        self.send_error(signed_out())
        self.finish()

    async def receive(self) -> dict[str, Any]:
        """The next message, which has a type. Raises WebSocketDisconnect when there is none."""
        try:
            text = await self._websocket.receive_text()
        except KeyError as error:
            raise malformed("Messages must be text.") from error
        except WebSocketDisconnected as error:
            # Sending found out first that the replica is gone.
            raise WebSocketDisconnect from error
        try:
            message = json.loads(text)
        except (ValueError, RecursionError) as error:
            raise malformed("The message is not valid JSON.") from error
        if not isinstance(message, dict) or not isinstance(message.get("type"), str):
            raise malformed("The message has no type.")
        return message

    async def pause(self, seconds: float) -> None:
        """Read nothing for this long. Sending goes on."""
        await pause(self._websocket, seconds)

    def finish(self) -> None:
        """Send what is left, then close, also if the replica does not take it in time."""
        if self.is_finished:
            return
        self.is_finished = True
        self._outbox.shutdown()
        cut_off_after(self._websocket, CLOSE_TIMEOUT_SECONDS)

    async def write(self) -> None:
        # A replica that is gone shows in receive, which ends the connection.
        with suppress(WebSocketDisconnect):
            with suppress(asyncio.QueueShutDown):
                while True:
                    outgoing = await self._outbox.get()
                    if outgoing is None:
                        await self._write_news()
                        continue
                    await self._websocket.send_text(outgoing.text)
                    outgoing.span.end()
                    self._waiting_length -= outgoing.counted_length
                    if outgoing.propagation:
                        outgoing.propagation.note_sent()
            await self._websocket.close()

    async def _write_news(self) -> None:
        self._is_news_waiting = False
        # Someone who was just removed must not see where the others are now.
        for news in [] if self.is_finished else self._news.take():
            await self._websocket.send_text(news)


class Rooms:
    """The connections of each trip on this server, and the user behind each.

    What happens in a room also happens on the other servers, as fast as the link to them allows.
    What the link loses is found by comparing with Postgres.
    """

    def __init__(
        self,
        postgres: AsyncConnectionPool,
        link: ServerLink,
        compare_interval_seconds: int,
        presence_check_seconds: int,
    ) -> None:
        self._postgres = postgres
        self._link = link
        self._compare_interval_seconds = compare_interval_seconds
        self._rooms: dict[str, dict[Connection, User]] = {}
        self._presence_check_seconds = presence_check_seconds
        self._presence = PresenceRelay(
            link, presence_check_seconds, self._people_here, self._show_people
        )

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        """Stay in step with the other servers."""
        async with asyncio.TaskGroup() as tasks:

            def take(message: Mapping[str, Any]) -> None:
                self._take_from_another_server(message, tasks)

            background = [
                tasks.create_task(self._link.send_waiting()),
                tasks.create_task(self._link.send_waiting_latest()),
                tasks.create_task(self._link.receive(CHANNEL, take)),
                tasks.create_task(self._link.receive(LATEST_CHANNEL, take)),
                tasks.create_task(self._compare_regularly()),
                tasks.create_task(self._check_presence_regularly()),
            ]
            yield
            for task in background:
                task.cancel()
        await self._link.close()

    def enter(self, trip_id: str, connection: Connection, user: User) -> None:
        self._rooms.setdefault(trip_id, {})[connection] = user
        ROOMS.set(len(self._rooms))

    def leave(self, trip_id: str, connection: Connection) -> None:
        room = self._rooms.get(trip_id, {})
        room.pop(connection, None)
        if not room:
            self._rooms.pop(trip_id, None)
        ROOMS.set(len(self._rooms))
        if connection.presence:
            self._presence.note_change_here(trip_id)

    def close(self, trip_id: str) -> None:
        self._close_here(trip_id)
        self._link.send({"type": "close", "trip_id": trip_id})

    def relay(
        self,
        trip_id: str,
        sender: Connection,
        operations: Sequence[Mapping[str, object]],
        received_at: float,
    ) -> None:
        """Send operations to everyone on the trip except their sender, whatever their server.

        They came at this time by the wall clock, from which their propagation is measured.
        """
        text = json.dumps({"type": "ops", "ops": operations})
        format_version = newest_format(operations)
        propagation = Propagation(PropagationPath.SAME_SERVER, received_at)
        self._relay_here(trip_id, text, format_version, propagation, sender)
        self._link.send(
            {
                "type": "relay",
                "trip_id": trip_id,
                "text": text,
                "format_version": format_version,
                "received_at": received_at,
            }
        )

    def show_presence(
        self, trip_id: str, connection: Connection, user: User, presence: Presence
    ) -> None:
        """Show the others on the trip where someone is now, whatever their server."""
        if connection.presence is None and self._count_present(trip_id, user) >= MAX_PER_USER:
            return
        connection.heard_at = time.monotonic()
        if presence != connection.presence:
            connection.presence = presence
            connection.moved_at_ms = now_ms()
            self._presence.note_change_here(trip_id)

    async def recheck_access(self, trip_id: str, user_id: str) -> None:
        """Apply a changed role or a removal to the user's open connections (ADR 0014).

        Call it after the change is committed.
        """
        self._link.send({"type": "recheck_access", "trip_id": trip_id, "user_id": user_id})
        await self._recheck_here(trip_id, user_id)

    def end_session(self, session_hash: bytes) -> None:
        """Close every connection of a session, whatever their server.

        Call it after the session was deleted. Nothing brings one back, so unlike a role it does
        not have to be read again.
        """
        self._end_session_here(session_hash)
        self._link.send({"type": "end_session", "session_hash": session_hash.hex()})

    def _take_from_another_server(
        self, message: Mapping[str, Any], tasks: asyncio.TaskGroup
    ) -> None:
        if message["type"] == "end_session":
            self._end_session_here(bytes.fromhex(message["session_hash"]))
            return
        trip_id = message["trip_id"]
        match message["type"]:
            case "relay":
                if trip_id not in self._rooms:
                    return
                # A server of an earlier version does not say when it was received.
                received_at = message.get("received_at")
                propagation = (
                    Propagation(PropagationPath.REDIS, received_at)
                    if isinstance(received_at, float)
                    else None
                )
                # A server that does not say so knows only the first format.
                format_version = message.get("format_version", 1)
                with continue_trace("take from another server", message):
                    self._relay_here(trip_id, message["text"], format_version, propagation)
            case "close":
                self._close_here(trip_id)
            case "recheck_access":
                # On its own, because it waits for Postgres while others want their messages.
                tasks.create_task(self._recheck_here(trip_id, message["user_id"]))
            case "presence":
                self._presence.take_from_another_server(
                    trip_id, message["server"], message["people"]
                )
            case unknown:
                raise ValueError(f"unknown type {unknown}")

    def _relay_here(
        self,
        trip_id: str,
        text: str,
        format_version: int,
        propagation: Propagation | None,
        sender: Connection | None = None,
    ) -> None:
        for connection in self._rooms.get(trip_id, {}).keys() - {sender}:
            span = start_step("send to a connection")
            connection.send_operations(text, format_version, propagation, span)

    def _count_present(self, trip_id: str, user: User) -> int:
        room = self._rooms.get(trip_id, {})
        return sum(each.presence is not None for each, owner in room.items() if owner.id == user.id)

    def _people_here(self, trip_id: str) -> People:
        return {
            connection.id: {
                **connection.presence.shown_as(user, connection.role),
                "moved_at": connection.moved_at_ms,
            }
            for connection, user in self._rooms.get(trip_id, {}).items()
            # Someone who was removed is finished before their connection is closed.
            if connection.presence and connection.role and not connection.is_finished
        }

    def _show_people(self, trip_id: str, people: People) -> None:
        for connection in self._rooms.get(trip_id, {}):
            if connection.presence and not connection.is_finished:
                connection.show_people(people)

    async def _check_presence_regularly(self) -> None:
        while True:
            await asyncio.sleep(self._presence_check_seconds)
            for trip_id, room in self._rooms.items():
                for connection in room:
                    self._check_presence(trip_id, connection)
                self._presence.repeat(trip_id)
            self._presence.forget_silent_servers()

    def _check_presence(self, trip_id: str, connection: Connection) -> None:
        if not connection.presence:
            return
        if time.monotonic() - connection.heard_at > self._presence.lifetime_seconds:
            # It is shown again once it answers.
            connection.presence = None
            self._presence.note_change_here(trip_id)
        connection.check_presence()

    def _close_here(self, trip_id: str) -> None:
        for connection in self._rooms.get(trip_id, {}):
            connection.finish()

    def _end_session_here(self, session_hash: bytes) -> None:
        for room in self._rooms.values():
            for connection in room:
                if connection.session_hash == session_hash:
                    connection.end_session()

    async def _recheck_here(self, trip_id: str, user_id: str) -> None:
        room = self._rooms.get(trip_id, {})
        connections = [(each, user) for each, user in room.items() if user.id == user_id]
        for connection, user in connections:
            await self._recheck(trip_id, connection, user)

    async def _recheck(self, trip_id: str, connection: Connection, user: User) -> None:
        async with connection.role_lock:
            try:
                async with self._postgres.connection() as database:
                    role = await lock_role(database, trip_id, user)
            except psycopg.Error as error:
                logger.error("Postgres failed while checking access again: %r", error)
                # Access is checked when the replica comes back.
                connection.finish()
                return
            if role is None:
                connection.send_error(no_access())
                connection.finish()
            elif role != connection.role:
                connection.role = role
                connection.send({"type": "role", "role": role})
            else:
                return
            # It says what the others may see of them.
            self._presence.note_change_here(trip_id)

    async def _compare_regularly(self) -> None:
        while True:
            await asyncio.sleep(self._compare_interval_seconds)
            try:
                async with asyncio.timeout(COMPARE_TIMEOUT_SECONDS):
                    await self._compare()
            except (psycopg.Error, TimeoutError) as error:
                # The next round finds the same.
                logger.error("Postgres failed while comparing: %r", error)

    async def _compare(self) -> None:
        """Find what messages from other servers left out (ADR 0017)."""
        caught_up = [
            (trip_id, connection, user)
            for trip_id, room in self._rooms.items()
            for connection, user in room.items()
            if connection.role is not None
        ]
        if not caught_up:
            return
        trip_ids = list({trip_id for trip_id, _, _ in caught_up})
        session_hashes = {connection.session_hash for _, connection, _ in caught_up}
        async with self._postgres.connection() as database:
            roles = await find_roles(database, trip_ids)
            vectors = await read_version_vectors(database, trip_ids)
            ended = await find_ended_sessions(database, session_hashes)
        changed = []
        for trip_id, connection, user in caught_up:
            if connection.session_hash in ended:
                connection.end_session()
            elif roles.get((trip_id, user.id)) == connection.role:
                connection.tell_stored(vectors.get(trip_id, {}))
            else:
                changed.append((trip_id, connection, user))
        # Afterwards, because these may have to wait.
        for trip_id, connection, user in changed:
            await self._recheck(trip_id, connection, user)
            connection.tell_stored(vectors.get(trip_id, {}))
