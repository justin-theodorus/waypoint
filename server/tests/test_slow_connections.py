"""Replicas that read too slowly or connect too fast, and what the others notice of them."""

import contextlib
import random
import socket
import subprocess
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
from uuid import uuid4

from waypoint_core import Operation, Replica
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer
from .metrics_client import start_measured, wait_for_metric
from .sync_client import (
    Connection,
    ack_of,
    create_trip,
    join_trip,
    now_ms,
    relay_of,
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
LONG_CATCH_UP_MESSAGES = 25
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
        _open_plain(server, ada) as author,
        _open_plain(server, ada) as other,
        _open_plain(server, grace) as stalled,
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
        with contextlib.suppress(ConnectionClosed):
            while True:
                stalled.receive()

        with join_trip(server, grace, trip_id, stalled.replica) as returned:
            assert returned.replica.trip() == author.replica.trip()


def test_a_replica_can_take_its_time_for_a_long_catch_up(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_measured(start_server)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        stop = _add_stop(author)
        for _ in range(LONG_CATCH_UP_MESSAGES):
            notes = _write_notes(author, stop)
            author.send_operations(*notes)
            assert author.receive() == ack_of(*notes)

        with _open_plain(server, ada) as opened:
            opened.say_hello(trip_id)
            wait_for_metric(server, "waypoint_connections", 2)
            following = author.add_day()
            author.send_operations(following)
            assert author.receive() == ack_of(following)

            while opened.replica.trip() != author.replica.trip():
                assert opened.receive()["type"] in ("catchup", "ops")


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


def _add_stop(author: Connection) -> Operation:
    stop = author.replica.add_stop(day=None, after=None, now_ms=now_ms())
    author.send_operations(stop)
    assert author.receive() == ack_of(stop)
    return stop


def _write_notes(author: Connection, stop: Operation) -> list[Operation]:
    """Several long notes that cannot be compressed much."""
    return [
        author.replica.set_stop_field(
            stop.id, "notes", "".join(random.choices(LETTERS, k=NOTE_LENGTH)), now_ms=now_ms()
        )
        for _ in range(NOTES_PER_MESSAGE)
    ]


@contextlib.contextmanager
def _open_plain(server: Server, user: SignedInUser) -> Iterator[Connection]:
    """A connection that takes little from the network until someone calls receive.

    Without compression, which would take most of the time.
    """
    address = urlsplit(server.url)
    with socket.socket() as plain:
        plain.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, RECEIVE_BUFFER_BYTES)
        plain.connect((address.hostname, address.port))
        with connect(
            f"{server.url.replace('http', 'ws', 1)}/api/sync",
            sock=plain,
            additional_headers={"Cookie": f"waypoint_session={user.session}"},
            compression=None,
            max_size=None,
            max_queue=1,
            close_timeout=0,
        ) as opened:
            yield Connection(opened, Replica(uuid4().hex, user.id))


def _memory_of(server: Server) -> int:
    """The resident memory of its process, in bytes."""
    command = ["ps", "-o", "rss=", "-p", str(server.process.pid)]
    return int(subprocess.run(command, capture_output=True, text=True, check=True).stdout) * 1024
