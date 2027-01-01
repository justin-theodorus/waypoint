"""Replicas that read too slowly or connect too fast, and what the others notice of them."""

import asyncio
import contextlib
import json
import random
import socket
import subprocess
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from typing import Any, cast
from urllib.parse import urlsplit
from uuid import uuid4

import psycopg
import pytest
from fastapi import WebSocket
from waypoint_core import Operation, Replica, Trip
from waypoint_server import rooms
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus
from websockets.frames import CloseCode

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer
from .metrics_client import read_metric, start_measured, wait_for_metric
from .sync_client import (
    Connection,
    ack_of,
    create_trip,
    join_trip,
    now_ms,
    open_socket,
    relay_of,
    wait_for_blocked_connection,
)

MEGABYTE = 1_000_000
NOTES_PER_MESSAGE = 2
# Two bytes each when stored and six when relayed.
LETTERS = "".join(map(chr, range(0x100, 0x500)))
NOTE_LENGTH = 15_000
# Until the memory of a server no longer grows with what it has ever done.
WARM_UP_MESSAGES = 40
# Relayed as about 180 kB each, so together more than the memory may grow.
UNREAD_MESSAGES = 200
MESSAGES_PER_MEASUREMENT = 10
MAX_GROWTH_BYTES = 20 * MEGABYTE
# More than the server lets wait for one connection, if it were not a catch-up.
LONG_CATCH_UP_NOTES = 35
# About 18 MB when sent, so more than the system takes on behalf of a stalled reader.
CATCH_UP_MESSAGES = 10
NOTES_PER_CATCH_UP_MESSAGE = 20
# Several seconds for all of that, but much less for what the system takes on.
SLOW_SECONDS_PER_READ = 0.02
# Several times as often as the server tells anyone.
MOVES = 100
SECONDS_BETWEEN_MOVES = 0.02
# Small, so that the system does not take much on behalf of a stalled reader.
RECEIVE_BUFFER_BYTES = 65_536


def test_a_stalled_reader_takes_little_memory_and_nobody_waits_for_it(
    start_server: StartServer, create_users: CreateUsers, add_member: AddMember
) -> None:
    server = start_measured(start_server)
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)

    with (
        _open_plain(server, ada) as (author, _),
        _open_plain(server, ada) as (other, _),
        _open_plain(server, grace) as (stalled, may_read),
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        for each in (author, other, stalled):
            each.join(trip_id)
        stop = _add_stop(author)
        for reader in (other, stalled):
            assert reader.receive() == relay_of(stop)

        def write(*readers: Connection) -> None:
            notes = _write_notes(author, stop)
            reading = [pool.submit(reader.receive) for reader in readers]
            author.send_operations(*notes)
            assert author.receive() == ack_of(*notes)
            for each in reading:
                assert each.result() == relay_of(*notes)

        for _ in range(WARM_UP_MESSAGES):
            write(other, stalled)
        may_read.clear()
        before = _memory_of(server)
        largest = before
        for _ in range(UNREAD_MESSAGES // MESSAGES_PER_MEASUREMENT):
            for _ in range(MESSAGES_PER_MEASUREMENT):
                write(other)
            largest = max(largest, _memory_of(server))

        print(f"The memory grew by {largest - before} bytes")
        assert largest - before < MAX_GROWTH_BYTES
        # Cut off, or the server would keep the last messages for as long as the reader likes.
        wait_for_metric(server, "waypoint_connections", 2)
        may_read.set()
        with contextlib.suppress(ConnectionClosed):
            while True:
                stalled.receive()

        with join_trip(server, grace, trip_id, stalled.replica) as returned:
            assert returned.replica.trip() == author.replica.trip()


def test_presence_does_not_pile_up_for_a_slow_reader(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id, _ = _create_long_trip(server, ada)

    with (
        join_trip(server, ada, trip_id) as mover,
        join_trip(server, ada, trip_id) as watcher,
        _open_plain(server, ada) as (slow, may_read),
    ):
        may_read.clear()
        slow.say_hello(trip_id)
        slow.show()
        watcher.show()
        place = {"type": "day", "id": asdict(mover.replica.trip().days[0].id)}
        for step in range(MOVES + 1):
            mover.show(place, {"x": step / MOVES, "y": 0})
            time.sleep(SECONDS_BETWEEN_MOVES)
        # So the server has told the others where the mover is now.
        while not _has_pointer_at(watcher.receive(), 1):
            pass
        day = mover.add_day()
        mover.send_operations(day)

        may_read.set()
        assert slow.receive(timeout=30)["type"] == "catchup"
        received = [slow.receive()]
        while received[-1]["type"] != "ops":
            received.append(slow.receive())
        assert received.pop() == relay_of(day)
        # It may have been a check, and not where the mover is, that was being sent.
        presence = [each for each in received if each["type"] == "presence"]
        assert len(presence) <= 2
        assert _has_pointer_at(presence[-1], 1)


class _StalledSocket:
    """A WebSocket that takes nothing until it may."""

    def __init__(self) -> None:
        self.may_take = asyncio.Event()
        self.taken = asyncio.Queue[Any]()

    async def send_text(self, text: str) -> None:
        await self.may_take.wait()
        self.taken.put_nowait(json.loads(text))


def test_waiting_presence_takes_no_room_from_what_must_arrive() -> None:
    async def scenario() -> None:
        socket = _StalledSocket()
        connection = rooms.Connection(cast(WebSocket, socket))
        writing = asyncio.create_task(connection.write())
        shown_length = 0
        moves = 0
        while shown_length < 2 * rooms.MAX_WAITING_LENGTH:
            moves += 1
            people = {str(each): {"moves": moves} for each in range(1_000)}
            connection.show_people(people)
            shown_length += len(json.dumps(people))
            await asyncio.sleep(0)
        # As much as may wait, with the quotes around it.
        text = "x" * (rooms.MAX_WAITING_LENGTH - 2)
        connection.send_text(json.dumps(text))
        assert not connection.is_finished

        socket.may_take.set()
        [first, latest, other] = [await socket.taken.get() for _ in range(3)]
        assert {each["moves"] for each in first["people"]} == {1}
        assert {each["moves"] for each in latest["people"]} == {moves}
        assert other == text
        writing.cancel()

    asyncio.run(asyncio.wait_for(scenario(), timeout=30))


def test_a_long_catch_up_is_sent_however_much_is_already_waiting(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with (
        _open_plain(server, ada) as (author, _),
        _open_plain(server, ada) as (joining, may_read),
        psycopg.connect(postgres_url, autocommit=True) as postgres,
    ):
        author.join(trip_id)
        stop = _add_stop(author)
        with postgres.transaction():
            # Holds the server up after it has begun to relay to this connection, but before it
            # reads the catch-up.
            postgres.execute("LOCK TABLE snapshots IN ACCESS EXCLUSIVE MODE")
            may_read.clear()
            joining.say_hello(trip_id)
            wait_for_blocked_connection(postgres)
            # Longer than the bound, so the next one has to wait until some of it has been read.
            for operations in (_write_notes(author, stop, LONG_CATCH_UP_NOTES), [author.add_day()]):
                author.send_operations(*operations)
                assert author.receive() == ack_of(*operations)

        # By the time that a later one has its catch-up, this one's is waiting too.
        with join_trip(server, ada, trip_id):
            pass
        may_read.set()
        while joining.replica.trip() != author.replica.trip():
            assert joining.receive()["type"] in ("catchup", "ops")


def test_a_stalled_reader_is_cut_off_on_a_trip_where_nothing_happens(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_measured(start_server, WAYPOINT_PING_SECONDS="1")
    [ada] = create_users(1)
    trip_id, _ = _create_long_trip(server, ada)

    with _open_plain(server, ada) as (stalled, may_read):
        may_read.clear()
        stalled.say_hello(trip_id)
        wait_for_metric(server, "waypoint_connections", 1)
        wait_for_metric(server, "waypoint_connections", 0)


def test_a_server_that_stops_closes_every_connection_and_waits_for_no_stalled_reader(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_measured(start_server)
    [ada] = create_users(1)
    trip_id, _ = _create_long_trip(server, ada)

    with join_trip(server, ada, trip_id) as member, _open_plain(server, ada) as (stalled, may_read):
        caught_up = "waypoint_caught_up_operations_total"
        before = read_metric(server, caught_up, {"reason": "open"})
        operation_count = sum(member.replica.version_vector().values())
        may_read.clear()
        stalled.say_hello(trip_id)
        wait_for_metric(server, caught_up, before + operation_count, reason="open")

        with ThreadPoolExecutor(max_workers=1) as pool:
            stopping = pool.submit(server.stop)
            with pytest.raises(ConnectionClosed) as closed:
                member.receive()
            assert closed.value.rcvd is not None
            assert closed.value.rcvd.code == CloseCode.SERVICE_RESTART
            # Whoever comes back now must not end up here again.
            with (
                pytest.raises((OSError, InvalidHandshake)),
                open_socket(server, ada.session, open_timeout=1),
            ):
                pass
            stopping.result()


def test_a_slow_reader_gets_all_of_a_long_catch_up_and_stays_connected(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    ping_seconds = 2
    server = start_server(WAYPOINT_PING_SECONDS=str(ping_seconds))
    [ada] = create_users(1)
    trip_id, trip = _create_long_trip(server, ada)

    with _open_plain(server, ada, SLOW_SECONDS_PER_READ) as (slow, _):
        slow.say_hello(trip_id)
        started = time.monotonic()
        assert slow.receive(timeout=30)["type"] == "catchup"
        # Too long to answer the first ping in time.
        assert time.monotonic() - started > 2 * ping_seconds
        assert slow.replica.trip() == trip
        day = slow.add_day()
        slow.send_operations(day)
        assert slow.receive() == ack_of(day)


def test_connections_that_come_too_fast_are_turned_away_and_can_come_back(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_server(WAYPOINT_CONNECTIONS_PER_SECOND="2")
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with contextlib.ExitStack() as opened:
        connections = [opened.enter_context(join_trip(server, ada, trip_id))]
        turned_away = None
        while not turned_away:
            assert len(connections) < 50, "nobody is turned away"
            try:
                connections.append(opened.enter_context(join_trip(server, ada, trip_id)))
            except InvalidStatus as refusal:
                turned_away = refusal
        assert turned_away.response.status_code == 503

        # Those that got in work on.
        [author, *others] = connections
        day = author.add_day()
        author.send_operations(day)
        assert author.receive() == ack_of(day)
        for other in others:
            assert other.receive() == relay_of(day)

        time.sleep(1)
        with join_trip(server, ada, trip_id, author.replica) as returned:
            assert returned.replica.trip() == author.replica.trip()


def _has_pointer_at(message: dict[str, Any], x: float) -> bool:
    return any(each["pointer"] == {"x": x, "y": 0} for each in message.get("people", ()))


def _create_long_trip(server: Server, owner: SignedInUser) -> tuple[str, Trip | None]:
    trip_id = create_trip(server, owner)
    with _open_plain(server, owner) as (author, _):
        author.join(trip_id)
        stop = _add_stop(author)
        for _ in range(CATCH_UP_MESSAGES):
            notes = _write_notes(author, stop, NOTES_PER_CATCH_UP_MESSAGE)
            author.send_operations(*notes)
            assert author.receive() == ack_of(*notes)
    return trip_id, author.replica.trip()


def _add_stop(author: Connection) -> Operation:
    stop = author.replica.add_stop(day=None, after=None, now_ms=now_ms())
    author.send_operations(stop)
    assert author.receive() == ack_of(stop)
    return stop


def _write_notes(
    author: Connection, stop: Operation, count: int = NOTES_PER_MESSAGE
) -> list[Operation]:
    """Several long notes that cannot be compressed much."""
    return [
        author.replica.set_stop_field(
            stop.id, "notes", "".join(random.choices(LETTERS, k=NOTE_LENGTH)), now_ms=now_ms()
        )
        for _ in range(count)
    ]


class _PausableSocket(socket.socket):
    """Takes nothing from the network while it is paused, and otherwise as slowly as it is told."""

    def __init__(self, seconds_per_read: float) -> None:
        super().__init__()
        self._seconds_per_read = seconds_per_read
        self.may_read = threading.Event()
        self.may_read.set()

    def recv(self, bufsize: int, flags: int = 0) -> bytes:
        self.may_read.wait()
        time.sleep(self._seconds_per_read)
        return super().recv(bufsize, flags)


@contextlib.contextmanager
def _open_plain(
    server: Server, user: SignedInUser, seconds_per_read: float = 0
) -> Iterator[tuple[Connection, threading.Event]]:
    """A connection, and an event to clear when it has to stop reading.

    Without compression, which would take most of the time.
    """
    address = urlsplit(server.url)
    with _PausableSocket(seconds_per_read) as plain:
        plain.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, RECEIVE_BUFFER_BYTES)
        plain.connect((address.hostname, address.port))
        with open_socket(
            server, user.session, sock=plain, compression=None, close_timeout=0
        ) as opened:
            try:
                yield Connection(opened, Replica(uuid4().hex, user.id)), plain.may_read
            finally:
                plain.may_read.set()


def _memory_of(server: Server) -> int:
    """The resident memory of its process, in bytes."""
    command = ["ps", "-o", "rss=", "-p", str(server.process.pid)]
    return int(subprocess.run(command, capture_output=True, text=True, check=True).stdout) * 1024
