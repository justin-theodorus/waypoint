"""A member's side of the sync protocol, on the real core and a real WebSocket."""

import contextlib
import json
import time
from collections.abc import Iterator, Mapping
from dataclasses import asdict, dataclass, replace
from typing import Any, LiteralString
from uuid import uuid4

import psycopg
import pytest
from waypoint_core import (
    FORMAT_VERSION,
    Operation,
    Replica,
    Snapshot,
    operation_from_json,
    operation_to_json,
    snapshot_from_json,
)
from websockets.exceptions import ConnectionClosed
from websockets.sync.client import ClientConnection, connect
from websockets.typing import Origin

from .conftest import Address, SignedInUser

ANSWER_TIMEOUT_SECONDS = 5

TRIP: dict[str, Any] = {
    "name": "Lisbon with friends",
    "destination": "Lisbon",
    "start_date": "2027-05-01",
    "day_count": 3,
}


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def create_trip(server: Address, owner: SignedInUser) -> str:
    response = server.client(owner).post("/api/trips", json=TRIP)
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


@dataclass
class Connection:
    """One open WebSocket, and the replica behind it."""

    socket: ClientConnection
    replica: Replica
    # What the server said when the replica joined.
    role: str | None = None

    def send(self, message: object) -> None:
        self.socket.send(json.dumps(message))

    def send_operations(self, *operations: Operation) -> None:
        self.send({"type": "ops", "ops": [operation_to_json(each) for each in operations]})

    def receive(self, timeout: float = ANSWER_TIMEOUT_SECONDS) -> dict[str, Any]:
        """The next message, after answering any comparison before it as every replica does."""
        while (message := self.receive_any(timeout))["type"] == "vector":
            own = self.replica.version_vector()
            if any(seq > own.get(each, 0) for each, seq in message["version_vector"].items()):
                self.send({"type": "vector", "version_vector": own})
        if "snapshot" in message:
            self._start_from(snapshot_from_json(message["snapshot"]))
        if message["type"] in ("catchup", "ops"):
            self.replica.receive(map(operation_from_json, message["ops"]))
        return message

    def show(
        self,
        place: object = None,
        pointer: object = None,
        dragging: object = None,
        **more: object,
    ) -> None:
        """Say where on the trip this person is."""
        presence = {"place": place, "dragging": dragging, "pointer": pointer}
        self.send({"type": "presence", **presence, **more})

    def receive_any(self, timeout: float = ANSWER_TIMEOUT_SECONDS) -> dict[str, Any]:
        message = json.loads(self.socket.recv(timeout=timeout))
        assert isinstance(message, dict)
        return message

    def join(
        self,
        trip_id: str,
        version_vector: Mapping[str, int] | None = None,
        is_reconnect: bool = False,
    ) -> dict[str, Any]:
        """Say hello and return the answer."""
        self.say_hello(trip_id, version_vector, is_reconnect)
        # The server may relay operations of others before it answers.
        while (answer := self.receive())["type"] == "ops":
            pass
        return answer

    def say_hello(
        self,
        trip_id: str,
        version_vector: Mapping[str, int] | None = None,
        is_reconnect: bool = False,
    ) -> None:
        vector = self.replica.version_vector() if version_vector is None else version_vector
        self.send(
            {
                "type": "hello",
                "trip_id": trip_id,
                "version_vector": dict(vector),
                "format_version": FORMAT_VERSION,
                "is_reconnect": is_reconnect,
            }
        )

    def _start_from(self, snapshot: Snapshot) -> None:
        """Replace the replica by the same one with this snapshot, keeping what is only here."""
        only_here = self.replica.missing_from(snapshot.version_vector)
        self.replica = Replica(self.replica._replica_id, self.replica._author, snapshot)
        self.replica.receive(only_here)

    def add_day(self) -> Operation:
        """Add a day here only, after the others."""
        days = self.replica.trip().days
        return self.replica.add_day(after=days[-1].id if days else None, now_ms=now_ms())

    def is_closed_by_server(self) -> bool:
        try:
            self.receive()
        except ConnectionClosed:
            return True
        return False


@contextlib.contextmanager
def open_socket(
    server: Address, session: str | None, origin: str | None = None, **options: Any
) -> Iterator[ClientConnection]:
    with connect(
        f"{server.url.replace('http', 'ws', 1)}/api/sync",
        additional_headers={} if session is None else {"Cookie": f"waypoint_session={session}"},
        origin=None if origin is None else Origin(origin),
        proxy=None,
        max_size=None,
        **options,
    ) as socket:
        yield socket


@contextlib.contextmanager
def join_trip(
    server: Address,
    user: SignedInUser,
    trip_id: str,
    replica: Replica | None = None,
    origin: str | None = None,
    is_reconnect: bool = False,
) -> Iterator[Connection]:
    """Connect as a new replica, or as an existing one, and catch up."""
    with open_socket(server, user.session, origin) as socket:
        connection = Connection(socket, replica or Replica(uuid4().hex, user.id))
        answer = connection.join(trip_id, is_reconnect=is_reconnect)
        assert answer["type"] == "catchup", answer
        yield replace(connection, role=answer["role"])


def ack_of(*operations: Operation) -> dict[str, Any]:
    return {"type": "ack", "op_ids": [asdict(each.id) for each in operations]}


def relay_of(*operations: Operation) -> dict[str, Any]:
    return {"type": "ops", "ops": [operation_to_json(each) for each in operations]}


def wait_for_blocked_connection(postgres: psycopg.Connection, count: int = 1) -> None:
    """Until this many connections of the server wait for this one."""
    _wait_for_blocked(postgres, "pid", count)


def end_blocked_connection(postgres: psycopg.Connection) -> None:
    """End the server's connection that is waiting for this one."""
    _wait_for_blocked(postgres, "pg_terminate_backend(pid)")


def _wait_for_blocked(postgres: psycopg.Connection, act: LiteralString, count: int = 1) -> None:
    deadline = time.monotonic() + ANSWER_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        # A transaction otherwise keeps seeing what was going on at its first look.
        postgres.execute("SELECT pg_stat_clear_snapshot()")
        blocked = postgres.execute(
            f"""
            SELECT {act} FROM pg_stat_activity
            WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
            """
        ).fetchall()
        if len(blocked) >= count:
            return
        time.sleep(0.01)
    pytest.fail("the server did not wait for the lock")
