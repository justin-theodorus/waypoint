"""A simulated member: the real core on the real sync protocol, in one asyncio task.

It does what the board does. It edits whether or not it is connected, sends what is pending when it
can, and waits between attempts to connect as board/src/trip/Backoff.ts does. It also keeps its own
record of what the server acknowledged, to compare with what is stored.
"""

import asyncio
import json
import time
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from random import Random
from typing import Any
from uuid import uuid4

from waypoint_core import (
    FORMAT_VERSION,
    Operation,
    Replica,
    operation_from_json,
    operation_to_json,
    snapshot_from_json,
)
from waypoint_server.history import now_ms
from waypoint_server.sessions import SESSION_COOKIE
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake

# As in board/src/trip/TripSync.ts and Backoff.ts.
MAX_OPERATIONS_PER_MESSAGE = 100
FIRST_LIMIT_SECONDS = 2
LAST_LIMIT_SECONDS = 30
STEADY_SECONDS = 10
# For the closing handshake, which a server that is gone never answers.
CLOSE_TIMEOUT_SECONDS = 1

type Change = Callable[[Replica, int], Operation]
"""Makes one change on a replica at this time by the wall clock, in milliseconds."""


class MemberError(Exception):
    """The server did something that it never does to a working replica."""


@dataclass(frozen=True)
class SignedInUser:
    id: str
    email: str
    session: str


@dataclass
class _Link:
    """One connection, from its hello until it closes."""

    socket: ClientConnection
    is_caught_up: bool = False
    # What others did before the catch-up came.
    early: list[Operation] = field(default_factory=list)
    # How many of the member's operations need not be sent, or not again on this connection.
    sent_count: int = 0
    # Keeps the operations in order when two edits are sent at once.
    sending: asyncio.Lock = field(default_factory=asyncio.Lock)


class Member:
    """One replica of one trip, and the user behind it. Keep run() going to have it sync."""

    def __init__(
        self, url: str, user: SignedInUser, trip_id: str, rng: Random | None = None
    ) -> None:
        self._address = f"{url.replace('http', 'ws', 1)}/api/sync"
        self._user = user
        self._trip_id = trip_id
        self.replica_id = uuid4().hex
        self._backoff = _Backoff(rng or Random())
        self._link: _Link | None = None
        self._has_lost_connection = False
        self._online = asyncio.Event()
        self._online.set()
        self._stop_waiting = asyncio.Event()
        self.replica = Replica(self.replica_id, user.id)
        # Every operation made here, in order.
        self.made: list[Operation] = []
        # How many of those the server said it has stored, counting from the first.
        self.acknowledged_count = 0
        # How often a connection ended that had caught up, other than by going offline.
        self.lost_connections = 0

    @property
    def acknowledged(self) -> Sequence[Operation]:
        return self.made[: self.acknowledged_count]

    @property
    def pending(self) -> Sequence[Operation]:
        return self.made[self.acknowledged_count :]

    @property
    def is_online(self) -> bool:
        return self._online.is_set()

    @property
    def is_caught_up(self) -> bool:
        return self._link is not None and self._link.is_caught_up

    async def edit(self, change: Change) -> Operation:
        """Make a change here, and send it if there is a connection."""
        operation = change(self.replica, now_ms())
        self.made.append(operation)
        if self._link and self._link.is_caught_up:
            # If the connection closes, it stays pending and run() connects again.
            with suppress(ConnectionClosed):
                await self._send_unsent(self._link)
        return operation

    def go_offline(self) -> None:
        """Lose the network. What is on its way may or may not arrive."""
        self._online.clear()
        if link := self._link:
            self._link = None
            self._has_lost_connection |= link.is_caught_up
            link.is_caught_up = False
            link.socket.transport.abort()

    def go_online(self) -> None:
        """Get the network back, and connect at once, as a browser does."""
        self._online.set()
        self.connect_now()

    def connect_now(self) -> None:
        """Stop waiting between attempts, as when someone looks at the board again."""
        self._backoff.reset()
        self._stop_waiting.set()

    async def run(self) -> None:
        """Stay connected whenever the member is online, until cancelled.

        Raises MemberError if the server refuses something or takes back what it acknowledged.
        """
        while True:
            await self._online.wait()
            self._stop_waiting.clear()
            # The network, a server that is gone, or one that turns new connections away.
            with suppress(OSError, InvalidHandshake, ConnectionClosed):
                await self._sync()
            if self.is_online:
                await self._wait(self._backoff.next_delay_seconds())

    async def _wait(self, seconds: float) -> None:
        with suppress(TimeoutError):
            async with asyncio.timeout(seconds):
                await self._stop_waiting.wait()

    async def _sync(self) -> None:
        async with connect(
            self._address,
            additional_headers={"Cookie": f"{SESSION_COOKIE}={self._user.session}"},
            proxy=None,
            max_size=None,
            # A browser sends no pings either.
            ping_interval=None,
            close_timeout=CLOSE_TIMEOUT_SECONDS,
        ) as socket:
            # It may have gone offline meanwhile.
            if not self.is_online:
                return
            link = self._link = _Link(socket)
            try:
                await socket.send(self._hello())
                async for text in socket:
                    # Some of it may have come before it went offline.
                    if self._link is not link:
                        break
                    await self._handle(json.loads(text), link)
            finally:
                self._link = None
                if link.is_caught_up:
                    self._has_lost_connection = True
                    self.lost_connections += 1

    def _hello(self) -> str:
        return json.dumps(
            {
                "type": "hello",
                "trip_id": self._trip_id,
                "user_id": self._user.id,
                "version_vector": self.replica.version_vector(),
                "format_version": FORMAT_VERSION,
                "is_reconnect": self._has_lost_connection,
            }
        )

    async def _handle(self, message: Mapping[str, Any], link: _Link) -> None:
        match message["type"]:
            case "catchup":
                await self._catch_up(message, link)
            case "ops":
                operations = [operation_from_json(each) for each in message["ops"]]
                if link.is_caught_up:
                    self.replica.receive(operations)
                else:
                    link.early.extend(operations)
            case "ack":
                if any(each["replica_id"] != self.replica_id for each in message["op_ids"]):
                    raise MemberError(f"an acknowledgement for another replica: {message}")
                self._note_acknowledged(max(each["seq"] for each in message["op_ids"]))
            case "vector":
                own = self.replica.version_vector()
                if any(seq > own.get(each, 0) for each, seq in message["version_vector"].items()):
                    await link.socket.send(json.dumps({"type": "vector", "version_vector": own}))
            case "role":
                pass
            case unexpected:
                raise MemberError(f"unexpected {unexpected} from the server: {message}")

    async def _catch_up(self, message: Mapping[str, Any], link: _Link) -> None:
        if "snapshot" in message:
            snapshot = snapshot_from_json(message["snapshot"])
            only_here = self.replica.missing_from(snapshot.version_vector)
            self.replica = Replica(self.replica_id, self._user.id, snapshot)
            self.replica.receive(only_here)
        self.replica.receive(operation_from_json(each) for each in message["ops"])
        self.replica.receive(link.early)
        link.early.clear()

        # Also tells which of its operations were stored although the acknowledgement got lost.
        stored = message["version_vector"].get(self.replica_id, 0)
        if stored < self.acknowledged_count:
            raise MemberError(
                f"the server acknowledged {self.acknowledged_count} operations of replica "
                f"{self.replica_id}, and now has only {stored}"
            )
        self._note_acknowledged(stored)
        link.sent_count = self.acknowledged_count
        link.is_caught_up = True
        self._has_lost_connection = False
        self._backoff.note_connected()
        await self._send_unsent(link)

    def _note_acknowledged(self, seq: int) -> None:
        if seq > len(self.made):
            raise MemberError(f"the server has {seq} operations, but only {len(self.made)} exist")
        # The server stores the operations of a replica in order, so the last one covers the rest.
        self.acknowledged_count = max(self.acknowledged_count, seq)

    async def _send_unsent(self, link: _Link) -> None:
        async with link.sending:
            while batch := self.made[
                link.sent_count : link.sent_count + MAX_OPERATIONS_PER_MESSAGE
            ]:
                message = {"type": "ops", "ops": [operation_to_json(each) for each in batch]}
                await link.socket.send(json.dumps(message))
                link.sent_count += len(batch)


class _Backoff:
    """The waits of board/src/trip/Backoff.ts (ADR 0026)."""

    def __init__(self, rng: Random) -> None:
        self._rng = rng
        self._failures = 0
        self._connected_at: float | None = None

    def note_connected(self) -> None:
        self._connected_at = time.monotonic()

    def next_delay_seconds(self) -> float:
        if self._connected_at is not None:
            if time.monotonic() - self._connected_at >= STEADY_SECONDS:
                self.reset()
            self._connected_at = None
        limit = min(LAST_LIMIT_SECONDS, FIRST_LIMIT_SECONDS * 2**self._failures)
        self._failures += 1
        return self._rng.uniform(0, limit)

    def reset(self) -> None:
        self._failures = 0
