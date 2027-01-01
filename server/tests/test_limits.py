"""How often one user may ask for something, and how fast they may send operations (ADR 0033)."""

import contextlib
import json
import socket
import threading
import time
from collections.abc import Iterator
from itertools import batched, cycle
from statistics import median
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import psycopg
import pytest
from waypoint_core import Operation, Replica, operation_to_json
from websockets.frames import Frame, Opcode

from .conftest import CreateUsers, Server, SignedInUser, StartServer, sign_in
from .sync_client import (
    TRIP,
    Connection,
    ack_of,
    create_trip,
    join_trip,
    now_ms,
    open_socket,
    wait_for_blocked_connection,
)

HISTORY_READS_PER_MINUTE = 240
NEW_TRIPS_PER_HOUR = 100
OPERATIONS_AT_ONCE = 2_000
OPERATIONS_PER_SECOND = 100
OPERATIONS_PER_MESSAGE = 100
UNREACHABLE_REDIS = "redis://127.0.0.1:1"
# What someone notices while they wait for their own change.
NOTICEABLE_SECONDS = 1
CONNECTIONS_OF_THE_BUSY_ONE = 20


@pytest.fixture
def servers(start_server: StartServer) -> list[Server]:
    return [start_server(), start_server()]


def read_until_refused(servers: list[Server], user: SignedInUser, trip_id: str) -> int:
    """Read history in both ways and on all servers in turn. Returns how often that worked."""
    path = f"/api/trips/{trip_id}/history"
    clients = cycle([each.client(user) for each in servers])
    for count in range(2 * HISTORY_READS_PER_MINUTE):
        client = next(clients)
        if count % 3:
            answer = client.get(path)
        else:
            answer = client.post(f"{path}/missing", json={"version_vector": {}})
        if answer.status_code != 200:
            check_refusal(answer, "You have loaded history very often. Try again in ", 60)
            return count
    pytest.fail("history has no limit")


def check_refusal(answer: httpx.Response, problem: str, most_seconds: int) -> None:
    assert answer.status_code == 429
    assert 0 < int(answer.headers["Retry-After"]) <= most_seconds
    assert answer.json()["detail"].startswith(problem)


def test_reading_history_is_limited_for_each_user_on_all_servers_together(
    servers: list[Server], create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)

    assert read_until_refused(servers, ada, create_trip(servers[0], ada)) == (
        HISTORY_READS_PER_MINUTE
    )
    trip_id = create_trip(servers[0], grace)
    assert servers[0].client(grace).get(f"/api/trips/{trip_id}/history").status_code == 200


def test_creating_trips_is_limited_for_each_user_on_all_servers_together(
    servers: list[Server], create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    [here, there] = [each.client(ada) for each in servers]

    answers = [
        (there if number % 2 else here).post("/api/trips", json={**TRIP, "day_count": 1})
        for number in range(NEW_TRIPS_PER_HOUR + 1)
    ]

    assert {each.status_code for each in answers[:-1]} == {201}
    check_refusal(answers[-1], "You have created many trips. Try again in ", 60 * 60)
    assert answers[-1].json()["detail"].endswith(" minutes.")
    create_trip(servers[0], grace)


def test_without_redis_each_server_counts_by_itself(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    server = start_server(WAYPOINT_REDIS_URL=UNREACHABLE_REDIS)
    trip_id = create_trip(server, ada)

    # Each user gets some back while they read, and not all of them only after a minute.
    assert read_until_refused([server], ada, trip_id) >= HISTORY_READS_PER_MINUTE
    create_trip(server, grace)


@contextlib.contextmanager
def silent_redis() -> Iterator[str]:
    """The address of something that takes connections and never says anything."""
    with socket.create_server(("127.0.0.1", 0)) as listener:
        yield f"redis://127.0.0.1:{listener.getsockname()[1]}"


def test_nobody_waits_long_for_a_redis_that_does_not_answer(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    with silent_redis() as address:
        server = start_server(WAYPOINT_REDIS_URL=address)
        started = time.monotonic()
        trip_id = create_trip(server, ada)
        for _ in range(5):
            answer = server.client(ada).get(f"/api/trips/{trip_id}/history")
            assert answer.status_code == 200

        assert time.monotonic() - started < 2


def change_often(connection: Connection, count: int) -> list[Operation]:
    """Make changes here only."""
    return [
        connection.replica.set_trip_field("name", f"Name {number}", now_ms=now_ms())
        for number in range(count)
    ]


def send_all(connection: Connection, operations: list[Operation]) -> None:
    for batch in batched(operations, OPERATIONS_PER_MESSAGE, strict=False):
        connection.send_operations(*batch)


def expect_acks(connection: Connection, operations: list[Operation]) -> None:
    for batch in batched(operations, OPERATIONS_PER_MESSAGE, strict=False):
        while (answer := connection.receive())["type"] == "ops":
            pass
        assert answer == ack_of(*batch)


def test_a_thousand_operations_made_offline_are_accepted_at_once(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    with join_trip(server, ada, create_trip(server, ada)) as returned:
        operations = change_often(returned, 1_000)

        started = time.monotonic()
        send_all(returned, operations)
        expect_acks(returned, operations)
        seconds = time.monotonic() - started

    print(f"1,000 operations took {seconds:.2f} seconds")
    # Much less than that on a machine with nothing else to do.
    assert seconds < 3


def test_operations_that_come_too_fast_are_slowed_down_and_all_stored(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    # The answers to pings wait behind the operations.
    server = start_server(WAYPOINT_PING_SECONDS="1")
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as laptop, join_trip(server, ada, trip_id) as phone:
        first = change_often(laptop, OPERATIONS_AT_ONCE)
        second = change_often(phone, 5 * OPERATIONS_PER_SECOND)

        started = time.monotonic()
        send_all(laptop, first)
        expect_acks(laptop, first)
        send_all(phone, second)
        expect_acks(phone, second)
        seconds = time.monotonic() - started

    print(f"Sending more than the limit took {seconds:.2f} seconds")
    # The last message is read once the one before it has been paid for.
    assert seconds > 3.5
    with join_trip(server, ada, trip_id) as newcomer:
        stored = newcomer.replica.version_vector()
        assert stored[first[0].id.replica_id] == len(first)
        assert stored[second[0].id.replica_id] == len(second)


def test_signing_out_ends_connections_that_wait_because_they_were_too_fast(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with contextlib.ExitStack() as opened:
        connections = [opened.enter_context(join_trip(server, ada, trip_id)) for _ in range(4)]
        before = connections[0].replica.version_vector()
        allowed = change_often(connections[0], OPERATIONS_AT_ONCE)
        send_all(connections[0], allowed)
        expect_acks(connections[0], allowed)
        # All of them are read, because the server waits only before the next message of each.
        over = [change_often(each, OPERATIONS_PER_MESSAGE) for each in connections]
        for connection, operations in zip(connections, over, strict=True):
            connection.send_operations(*operations)
        for connection, operations in zip(connections, over, strict=True):
            expect_acks(connection, operations)
        pause_ends_at = time.monotonic() + len(over) * OPERATIONS_PER_MESSAGE / (
            OPERATIONS_PER_SECOND
        )
        for connection in connections:
            connection.send_operations(*change_often(connection, 1))
        time.sleep(0.5)

        started = time.monotonic()
        assert server.client(ada).delete("/api/sign-in").status_code == 204
        for connection in connections:
            # Otherwise the operation after the pause was accepted before.
            while (answer := connection.receive())["type"] == "ops":
                pass
            assert answer.get("code") == "signed_out", answer
            assert connection.is_closed_by_server()
        assert time.monotonic() - started < NOTICEABLE_SECONDS

    time.sleep(max(0, pause_ends_at - time.monotonic()) + 0.5)
    stored = read_stored(server, ada, trip_id)
    assert stored == before | {each[-1].id.replica_id: each[-1].id.seq for each in over}


def read_stored(server: Server, user: SignedInUser, trip_id: str) -> object:
    """The version vector of the trip, for a user who has signed out."""
    history = sign_in(server, user.email).get(f"/api/trips/{trip_id}/history")
    return history.json()["version_vector"]


def test_operations_that_wait_for_their_turn_are_not_stored_after_signing_out(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada] = create_users(1)
    lisbon, porto = create_trip(server, ada), create_trip(server, ada)
    with (
        join_trip(server, ada, lisbon) as storing,
        join_trip(server, ada, porto) as waiting,
        psycopg.connect(postgres_url, autocommit=True) as postgres,
    ):
        before = waiting.replica.version_vector()
        with postgres.transaction():
            postgres.execute("SELECT FROM members WHERE trip_id = %s FOR UPDATE", [lisbon])
            storing.send_operations(storing.add_day())
            wait_for_blocked_connection(postgres)
            waiting.send_operations(waiting.add_day())
            # Until the server has read it.
            time.sleep(0.5)

            assert server.client(ada).delete("/api/sign-in").status_code == 204
            for connection in (storing, waiting):
                assert connection.receive()["code"] == "signed_out"

    # Long enough to store both.
    time.sleep(0.5)
    assert read_stored(server, ada, porto) == before


@contextlib.contextmanager
def sending_without_end(server: Server, user: SignedInUser, connections: int) -> Iterator[None]:
    """Send as fast as the server takes it, on several connections at once."""
    trip_id = create_trip(server, user)
    address = urlsplit(server.url)

    def send(plain: socket.socket, message: bytes) -> None:
        # Until the other side closes it, or this one.
        with contextlib.suppress(OSError):
            while True:
                plain.sendall(message)

    with contextlib.ExitStack() as opened:
        senders = []
        for _ in range(connections):
            plain = socket.create_connection((address.hostname, address.port))
            opened.enter_context(plain)
            joined = opened.enter_context(
                open_socket(
                    server,
                    user.session,
                    sock=plain,
                    compression=None,
                    max_queue=None,
                    close_timeout=0,
                )
            )
            connection = Connection(joined, Replica(uuid4().hex, user.id))
            connection.join(trip_id)
            operations = change_often(connection, OPERATIONS_PER_MESSAGE)
            # The same ones again and again, so that making them takes no time here.
            text = json.dumps({"type": "ops", "ops": [*map(operation_to_json, operations)]})
            message = Frame(Opcode.TEXT, text.encode()).serialize(mask=True)
            senders.append((threading.Thread(target=send, args=[plain, message]), plain))
        for thread, _ in senders:
            thread.start()
        try:
            yield
        finally:
            for thread, plain in senders:
                with contextlib.suppress(OSError):
                    plain.shutdown(socket.SHUT_RDWR)
                thread.join()


def test_someone_who_sends_without_end_does_not_hold_up_another_trip(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_server()
    [ada, grace] = create_users(2)
    with (
        join_trip(server, ada, create_trip(server, ada)) as calm,
        sending_without_end(server, grace, connections=CONNECTIONS_OF_THE_BUSY_ONE),
    ):
        waits = []
        for _ in range(50):
            [change] = change_often(calm, 1)
            started = time.monotonic()
            calm.send_operations(change)
            assert calm.receive() == ack_of(change)
            waits.append(time.monotonic() - started)
            time.sleep(0.05)

    print(f"Median {median(waits) * 1000:.0f} ms, longest {max(waits) * 1000:.0f} ms")
    # Without the limits, half of them take about three times as long as this.
    assert median(waits) < 0.1
    assert max(waits) < NOTICEABLE_SECONDS


def test_a_server_stops_without_waiting_for_operations_that_come_too_fast(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_server()
    [ada] = create_users(1)
    with sending_without_end(server, ada, connections=CONNECTIONS_OF_THE_BUSY_ONE):
        # By then each connection has to wait for what all of them sent.
        time.sleep(2)
        started = time.monotonic()
        server.stop()
        assert time.monotonic() - started < 3
