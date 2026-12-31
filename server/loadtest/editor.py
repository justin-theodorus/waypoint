"""One simulated editor: a real connection, and a replica that merges only its own operations.

Merging what everyone else sends would keep the generator busy long before the servers. The replica
starts with the trip and then sees only what it makes itself, as if the rest were still on its way.
So its operations are valid, but they build on its own stops and never on those of others.
"""

import asyncio
import json
import time
from collections import Counter, deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from itertools import batched
from random import Random, random
from typing import Any

from waypoint_core import (
    FORMAT_VERSION,
    Replica,
    operation_from_json,
    operation_to_json,
)
from waypoint_server.rooms import MAX_OPERATIONS_PER_MESSAGE
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake

from .arrivals import Arrivals, Closures, Received
from .load import Load
from .planning import MAX_STOPS_PER_TRIP, Planner

# The board waits for a random time below this before it connects again (ADR 0026).
MAX_RECONNECT_DELAY_SECONDS = 2
OPEN_TIMEOUT_SECONDS = 30
# A server that is too busy to say goodbye must not hold up the report.
CLOSE_TIMEOUT_SECONDS = 1
# How Uvicorn closes a connection that does not answer its pings.
NO_ANSWER_CODE = 1011


class FaultyError(Exception):
    """A server did not accept what a working replica sends."""


@dataclass(frozen=True)
class Seat:
    """Who an editor is, and on which trip."""

    trip_id: str
    user_id: str
    session: str
    replica_id: str


class Editor:
    def __init__(
        self,
        sync_url: str,
        seat: Seat,
        load: Load,
        arrivals: Arrivals,
        note_made: Callable[[float, float], None],
    ) -> None:
        self._sync_url = sync_url
        self._seat = seat
        self._max_stops = max(1, MAX_STOPS_PER_TRIP // load.editors_per_trip)
        self._operations_per_editor = load.operations_per_editor
        self._others = load.editors_per_trip - 1
        self._note_made = note_made
        self._received = Received(arrivals, seat.replica_id)
        self._replica: Replica | None = None
        # Made and not acknowledged, with their sequence numbers.
        self._pending: deque[tuple[int, str]] = deque()
        self._has_made = asyncio.Event()
        self.is_ready = asyncio.Event()
        # Nothing is on its way any more, in either direction.
        self.is_settled = asyncio.Event()
        # Why it could not connect, if that ever happened.
        self.last_failure = "no server answered"
        self.acknowledged = 0
        self.closures = Closures()
        self.kinds = Counter[str]()

    async def stay_connected(self) -> None:
        """Take what the servers send and send what is pending, until cancelled."""
        while True:
            try:
                async with connect(
                    self._sync_url,
                    additional_headers={"Cookie": f"waypoint_session={self._seat.session}"},
                    proxy=None,
                    open_timeout=OPEN_TIMEOUT_SECONDS,
                    close_timeout=CLOSE_TIMEOUT_SECONDS,
                    # A page cannot ping either.
                    ping_interval=None,
                    max_size=None,
                    # Everything is taken off the connection at once, as a browser does.
                    max_queue=None,
                ) as socket:
                    await self._serve(socket)
            except* ConnectionClosed as ended:
                [error, *_] = ended.exceptions
                assert isinstance(error, ConnectionClosed)
                self.closures += _classify(error)
            except* (OSError, InvalidHandshake) as failed:
                # Turned away because many connect at once, or no server answers.
                self.last_failure = repr(failed.exceptions[0])
            await asyncio.sleep(random() * MAX_RECONNECT_DELAY_SECONDS)

    async def edit(self, due: list[float]) -> None:
        """Make an operation at each of these times, whatever has become of the earlier ones."""
        assert self._replica
        planner = Planner([self._replica], self._max_stops, Random(self._seat.replica_id))
        for each in due:
            if (delay := each - time.monotonic()) > 0:
                await asyncio.sleep(delay)
            self._note_made(each, time.monotonic())
            operation = planner.change(self._replica, time.time_ns() // 1_000_000)
            self.kinds[type(operation.change).__name__] += 1
            self._received.made(operation.id.seq)
            self._pending.append((operation.id.seq, json.dumps(operation_to_json(operation))))
            self._has_made.set()

    async def _serve(self, socket: ClientConnection) -> None:
        await self._say_hello(socket)
        # Operations of others may come before the answer.
        while (message := await self._receive(socket))["type"] != "catchup":
            self._take(message)
        self._acknowledge(message["version_vector"].get(self._seat.replica_id, 0))
        self._take(message)
        if self._replica is None:
            self._replica = Replica(self._seat.replica_id, self._seat.user_id)
            self._replica.receive(map(operation_from_json, message["ops"]))
        self.is_ready.set()
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(self._send_pending(socket))
            while True:
                self._take(message := await self._receive(socket))
                if message["type"] == "vector":
                    await self._ask_for_missing(socket, message["version_vector"])

    async def _say_hello(self, socket: ClientConnection) -> None:
        hello = {
            "type": "hello",
            "trip_id": self._seat.trip_id,
            "version_vector": self._received.version_vector,
            "format_version": FORMAT_VERSION,
            "is_reconnect": self._replica is not None,
        }
        await socket.send(json.dumps(hello))

    async def _receive(self, socket: ClientConnection) -> dict[str, Any]:
        message: dict[str, Any] = json.loads(await socket.recv())
        if message["type"] == "error":
            raise FaultyError(f"{message['code']}: {message['message']}")
        return message

    def _take(self, message: Mapping[str, Any]) -> None:
        received_at = time.monotonic()
        if "snapshot" in message:
            covered = message["snapshot"]["version_vector"]
            self._received.take_covered(covered, received_at)
        for operation in message.get("ops", ()):
            made_as = operation["id"]
            self._received.take(made_as["replica_id"], made_as["seq"], received_at)
        if message["type"] == "ack":
            self._acknowledge(max(each["seq"] for each in message["op_ids"]))
        if (
            self.acknowledged == self._operations_per_editor
            and self._received.from_others == self._operations_per_editor * self._others
        ):
            self.is_settled.set()

    def _acknowledge(self, seq: int) -> None:
        self.acknowledged = max(self.acknowledged, seq)
        while self._pending and self._pending[0][0] <= seq:
            self._pending.popleft()

    async def _ask_for_missing(self, socket: ClientConnection, stored: Mapping[str, int]) -> None:
        own = self._received.version_vector
        if any(seq > own.get(replica_id, 0) for replica_id, seq in stored.items()):
            await socket.send(json.dumps({"type": "vector", "version_vector": own}))

    async def _send_pending(self, socket: ClientConnection) -> None:
        """Send each operation as soon as it is made, and first those of an earlier connection."""
        sent = 0
        while True:
            self._has_made.clear()
            unsent = [each for each in self._pending if each[0] > sent]
            for batch in batched(unsent, MAX_OPERATIONS_PER_MESSAGE, strict=False):
                texts = ", ".join(text for _, text in batch)
                await socket.send(f'{{"type": "ops", "ops": [{texts}]}}')
                [*_, (sent, _)] = batch
            await self._has_made.wait()


def _classify(ended: ConnectionClosed) -> Closures:
    if ended.rcvd is None:
        return Closures(cut_off=1)
    return Closures(unresponsive=1) if ended.rcvd.code == NO_ANSWER_CODE else Closures(closed=1)
