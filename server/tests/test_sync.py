import contextlib
import json
import socket
import struct
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, replace
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from waypoint_core import (
    AddDay,
    DeleteDay,
    Operation,
    OperationId,
    Place,
    Replica,
    Timestamp,
    operation_to_json,
)
from websockets.exceptions import ConnectionClosed, InvalidStatus

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer, sign_in
from .metrics_client import start_measured, wait_for_metric
from .sync_client import (
    ANSWER_TIMEOUT_SECONDS,
    Connection,
    ack_of,
    create_trip,
    end_blocked_connection,
    join_trip,
    now_ms,
    open_socket,
    relay_of,
    wait_for_blocked_connection,
)

MINUTE_MS = 60_000
DAY_MS = 24 * 60 * MINUTE_MS
MAX_OPERATIONS_PER_MESSAGE = 100


def test_opening_a_trip_sends_all_of_it_to_a_new_replica(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with join_trip(server, ada, trip_id) as connection:
        trip = connection.replica.trip()

    assert (trip.name, trip.destination) == ("Lisbon with friends", "Lisbon")
    assert [day.date for day in trip.days] == ["2027-05-01", "2027-05-02", "2027-05-03"]


def test_the_answer_to_hello_says_what_time_it_is(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with open_socket(server, ada.session) as socket:
        before = now_ms()
        answer = Connection(socket, Replica(uuid4().hex, ada.id)).join(trip_id)

        assert before <= answer["server_time"] <= now_ms()


def test_a_returning_replica_gets_only_what_it_is_missing(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    with join_trip(server, grace, trip_id) as first_visit:
        replica = first_visit.replica
    with join_trip(server, ada, trip_id) as connection:
        added = [connection.add_day(), connection.add_day()]
        connection.send_operations(*added)
        assert connection.receive() == ack_of(*added)

    with open_socket(server, grace.session) as socket:
        answer = Connection(socket, replica).join(trip_id)

    assert answer["ops"] == [operation_to_json(each) for each in added]


def test_a_returning_replica_learns_which_of_its_operations_were_stored(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        replica = connection.replica
        stored = connection.add_day()
        connection.send_operations(stored)
        # Waits until it is stored, though the replica goes on as if this had been lost.
        assert connection.receive() == ack_of(stored)
        connection.add_day()

    with open_socket(server, ada.session) as socket:
        answer = Connection(socket, replica).join(trip_id)

    assert answer["ops"] == []
    assert answer["version_vector"] == {**replica.version_vector(), stored.id.replica_id: 1}


def test_a_replica_is_turned_away_when_someone_else_has_signed_in(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    hello = {**HELLO, "trip_id": trip_id, "user_id": ada.id}

    with open_socket(server, ada.session) as socket:
        socket.send(json.dumps(hello))
        assert json.loads(socket.recv(timeout=ANSWER_TIMEOUT_SECONDS))["type"] == "catchup"
    with open_socket(server, grace.session) as socket:
        socket.send(json.dumps(hello))
        assert json.loads(socket.recv(timeout=ANSWER_TIMEOUT_SECONDS))["code"] == "signed_out"


def test_an_accepted_operation_reaches_everyone_else_on_the_trip(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)

    with (
        join_trip(server, ada, trip_id) as author,
        join_trip(server, ada, trip_id) as other_browser,
        join_trip(server, grace, trip_id) as other_member,
    ):
        day = author.add_day()
        author.send_operations(day)

        # The author gets only the ack.
        assert author.receive() == ack_of(day)
        assert other_browser.receive() == relay_of(day)
        assert other_member.receive() == relay_of(day)
        answer = other_member.add_day()
        other_member.send_operations(answer)
        assert author.receive() == relay_of(answer)
        assert other_browser.receive() == relay_of(answer)
        assert author.replica.trip() == other_browser.replica.trip()


def test_operations_stay_on_their_own_trip(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    lisbon, porto = create_trip(server, ada), create_trip(server, ada)
    replica_id = uuid4().hex

    with (
        join_trip(server, ada, lisbon, Replica(replica_id, ada.id)) as on_lisbon,
        # Sequence numbers count from 1 in each trip.
        join_trip(server, ada, porto, Replica(replica_id, ada.id)) as on_porto,
    ):
        for connection in (on_lisbon, on_porto):
            day = connection.add_day()
            connection.send_operations(day)
            assert connection.receive() == ack_of(day)

        assert on_lisbon.replica.trip().days != on_porto.replica.trip().days


def test_an_operation_sent_twice_is_kept_and_relayed_once(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author, join_trip(server, ada, trip_id) as other:
        first = author.add_day()
        # A faulty replica that uses a sequence number again.
        changed = replace(first, change=AddDay(Place(None, "right")))
        following = author.add_day()

        for operation in (first, first, changed, following):
            author.send_operations(operation)
            assert author.receive() == ack_of(operation)

        assert other.receive() == relay_of(first)
        assert other.receive() == relay_of(following)
    with join_trip(server, ada, trip_id) as later:
        assert later.replica.trip() == author.replica.trip()


def test_an_operation_sent_many_times_at_once_is_kept_once(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    author = Replica(uuid4().hex, ada.id)
    operations = [author.set_trip_field("name", f"Trip {n}", now_ms=now_ms()) for n in range(20)]

    def send_all(_: int) -> None:
        with join_trip(server, ada, trip_id) as connection:
            for operation in operations:
                connection.send_operations(operation)
            acked = 0
            while acked < len(operations):
                acked += connection.receive()["type"] == "ack"

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(send_all, range(4)))

    with open_socket(server, ada.session) as socket:
        stored = Connection(socket, Replica(uuid4().hex, ada.id)).join(trip_id)["ops"]
    assert [each for each in stored if each["id"]["replica_id"] == operations[0].id.replica_id] == [
        operation_to_json(each) for each in operations
    ]


@pytest.mark.parametrize("session", [None, "made-up"])
def test_nobody_connects_without_signing_in(server: Server, session: str | None) -> None:
    with open_socket(server, session) as socket:
        connection = Connection(socket, Replica(uuid4().hex, uuid4().hex))

        assert connection.receive()["code"] == "signed_out"
        assert connection.is_closed_by_server()


def test_an_open_connection_ends_when_the_session_expires(start_server: StartServer) -> None:
    server = start_server(WAYPOINT_SESSION_LIFETIME_SECONDS="2")
    client = sign_in(server, f"{uuid4().hex}@example.com")
    ada = SignedInUser(**client.get("/api/me").json(), session=client.cookies["waypoint_session"])

    with join_trip(server, ada, create_trip(server, ada)) as connection:
        added = connection.add_day()
        connection.send_operations(added)

        assert connection.receive() == ack_of(added)
        assert connection.receive()["code"] == "signed_out"
        assert connection.is_closed_by_server()


def test_only_our_own_page_can_connect_from_a_browser(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    # Another port on the same host is the same site, so the browser sends the cookie.
    with (
        pytest.raises(InvalidStatus),
        open_socket(server, ada.session, origin="http://127.0.0.1:1"),
    ):
        pass
    with open_socket(server, ada.session, origin=server.url) as socket:
        answer = Connection(socket, Replica(uuid4().hex, ada.id)).join(trip_id)
        assert answer["type"] == "catchup"


def test_everyone_catches_up_again_when_storing_fails(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    """The operation may be stored all the same, and nobody would be told about it later."""
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with (
        join_trip(server, ada, trip_id) as author,
        join_trip(server, ada, trip_id) as other,
        psycopg.connect(postgres_url, autocommit=True) as postgres,
    ):
        with postgres.transaction():
            postgres.execute("SELECT FROM members WHERE trip_id = %s FOR UPDATE", [trip_id])
            day = author.add_day()
            author.send_operations(day)
            end_blocked_connection(postgres)

        assert author.is_closed_by_server()
        assert other.is_closed_by_server()
    with join_trip(server, ada, trip_id, author.replica) as again:
        again.send_operations(day)
        assert again.receive() == ack_of(day)


def test_a_connection_lost_while_storing_is_no_failure(
    start_server: StartServer,
    create_users: CreateUsers,
    add_member: AddMember,
    postgres_url: str,
) -> None:
    """The server may find out by sending, before it reads from the connection again."""
    server = start_measured(start_server)
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    with (
        join_trip(server, ada, trip_id) as lost,
        join_trip(server, grace, trip_id) as other,
        psycopg.connect(postgres_url, autocommit=True) as postgres,
    ):
        with postgres.transaction():
            postgres.execute(
                "SELECT FROM members WHERE trip_id = %s AND user_id = %s FOR UPDATE",
                [trip_id, ada.id],
            )
            day = lost.add_day()
            lost.send_operations(day)
            wait_for_blocked_connection(postgres)
            lost.socket.socket.setsockopt(
                socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0)
            )
            lost.socket.close_socket()
            # Sending only the first one is what tells the server.
            for _ in range(3):
                mine = other.add_day()
                other.send_operations(mine)
                assert other.receive() == ack_of(mine)

        assert other.receive() == relay_of(day)
        wait_for_metric(server, "waypoint_connections", 1)
        assert server.client().get("/healthz").status_code == 200
        assert "Traceback" not in server.log.read_text()


@pytest.mark.parametrize("is_real_trip", [True, False])
def test_only_members_can_open_a_trip(
    server: Server, create_users: CreateUsers, is_real_trip: bool
) -> None:
    [ada, eve] = create_users(2)
    trip_id = create_trip(server, ada) if is_real_trip else uuid4().hex

    with open_socket(server, eve.session) as socket:
        connection = Connection(socket, Replica(uuid4().hex, eve.id))
        answer = connection.join(trip_id)

        # The same for both, so that nobody can find out which trips exist.
        assert answer == {
            "type": "error",
            "code": "no_access",
            "message": "This trip does not exist, or you are not a member of it.",
        }
        assert connection.is_closed_by_server()


def refused_ids(answer: dict[str, Any], code: str) -> list[dict[str, Any]]:
    assert answer["type"] == "error", answer
    assert answer["code"] == code, answer
    assert answer["message"]
    ids: list[dict[str, Any]] = answer["op_ids"]
    return ids


def test_nobody_can_make_an_operation_in_someone_elses_name(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, eve] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, eve)

    with join_trip(server, ada, trip_id) as watcher, join_trip(server, eve, trip_id) as connection:
        forged = Replica(uuid4().hex, ada.id).set_trip_field("name", "Eve's", now_ms=now_ms())
        connection.send_operations(forged)
        assert refused_ids(connection.receive(), "rejected") == [asdict(forged.id)]

        # The next thing the watcher hears about is a real one.
        day = connection.add_day()
        connection.send_operations(day)
        assert watcher.receive() == relay_of(day)


def test_nobody_can_use_someone_elses_replica(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, eve] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, eve)
    with join_trip(server, ada, trip_id) as victim, join_trip(server, eve, trip_id) as attacker:
        first = victim.add_day()
        victim.send_operations(first)
        assert victim.receive() == ack_of(first)
        second = victim.add_day()

        stolen = replace(second, author=eve.id)
        attacker.receive()
        attacker.send_operations(stolen)

        assert refused_ids(attacker.receive(), "rejected") == [asdict(stolen.id)]
        victim.send_operations(second)
        assert victim.receive() == ack_of(second)


def test_viewers_can_follow_but_not_change_a_trip(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, vera] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, vera, "viewer")

    with join_trip(server, ada, trip_id) as editor, join_trip(server, vera, trip_id) as viewer:
        refused = viewer.add_day()
        viewer.send_operations(refused)
        assert refused_ids(viewer.receive(), "rejected") == [asdict(refused.id)]

        day = editor.add_day()
        editor.send_operations(day)
        assert viewer.receive() == relay_of(day)


def _set_name(connection: Connection, value: str) -> Operation:
    return connection.replica.set_trip_field("name", value, now_ms=now_ms())


def _with_change(change: dict[str, Any]) -> Callable[[Connection], object]:
    return lambda connection: {**operation_to_json(connection.add_day()), "change": change}


def _too_far_ahead(connection: Connection) -> object:
    late = Timestamp(now_ms() + MINUTE_MS + 5_000, 0)
    return operation_to_json(replace(connection.add_day(), timestamp=late))


def _after_a_gap(connection: Connection) -> object:
    connection.add_day()
    return operation_to_json(connection.add_day())


def _to_something_unknown(connection: Connection) -> object:
    unknown = DeleteDay(OperationId(uuid4().hex, 1))
    return operation_to_json(replace(connection.add_day(), change=unknown))


def _by_a_replica_with_a_short_id(connection: Connection) -> object:
    operation = connection.add_day()
    return operation_to_json(replace(operation, id=OperationId("abc", 1)))


@pytest.mark.parametrize(
    "make_operation",
    [
        lambda _: None,
        lambda _: "add a day",
        lambda _: {},
        _with_change({"type": "burn_trip"}),
        _with_change({"type": "set_trip_field", "field": "name", "value": 1.5}),
        _with_change({"type": "set_trip_field", "field": "name", "value": "\ud800"}),
        _with_change({"type": "set_trip_field", "field": "name", "value": "\0"}),
        lambda connection: operation_to_json(_set_name(connection, "x" * 40_000)),
        # Few characters, but many bytes.
        lambda connection: operation_to_json(_set_name(connection, "\N{EURO SIGN}" * 15_000)),
        _too_far_ahead,
        _after_a_gap,
        _to_something_unknown,
        _by_a_replica_with_a_short_id,
    ],
)
def test_operations_that_no_replica_should_send_are_refused(
    server: Server, create_users: CreateUsers, make_operation: Callable[[Connection], object]
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        connection.send({"type": "ops", "ops": [make_operation(connection)]})
        refused_ids(connection.receive(), "refused")

    with join_trip(server, ada, trip_id) as later:
        assert len(later.replica.trip().days) == 3
        # The connection works on, for a replica that starts again.
        day = later.add_day()
        later.send_operations(day)
        assert later.receive() == ack_of(day)


def test_operations_made_with_a_clock_that_is_a_day_fast_are_refused_and_a_day_slow_accepted(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        for lead_ms, is_accepted in [(-DAY_MS, True), (MINUTE_MS - 5_000, True), (DAY_MS, False)]:
            replica = Replica(uuid4().hex, ada.id)
            name = replica.set_trip_field("name", "Porto", now_ms=now_ms() + lead_ms)
            connection.send_operations(name)

            answer = connection.receive()
            assert (answer == ack_of(name)) == is_accepted
    assert refused_ids(answer, "refused") == [asdict(name.id)]


def test_a_long_note_is_accepted(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        stop = connection.replica.add_stop(day=None, after=None, now_ms=now_ms())
        # The longest one that the app allows, in characters that take four bytes each.
        notes = connection.replica.set_stop_field(
            stop.id, "notes", "\N{AIRPLANE}\N{ROCKET}" * 2_500, now_ms=now_ms()
        )
        connection.send_operations(stop, notes)

        assert connection.receive() == ack_of(stop, notes)


def test_a_message_can_be_as_long_as_its_operations_may_be(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        stop = connection.replica.add_stop(day=None, after=None, now_ms=now_ms())
        notes = [
            connection.replica.set_stop_field(stop.id, "notes", "x" * 32_000, now_ms=now_ms())
            for _ in range(MAX_OPERATIONS_PER_MESSAGE - 1)
        ]
        connection.send_operations(stop, *notes)
        assert connection.receive() == ack_of(stop, *notes)

        # The server stops reading a longer one, so sending it may already fail.
        with contextlib.suppress(ConnectionClosed):
            connection.send({"type": "ops", "ops": [], "padding": "x" * 5_000_000})
        assert connection.is_closed_by_server()


def test_operations_before_a_refused_one_are_kept(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection, join_trip(server, ada, trip_id) as other:
        good, bad, after = connection.add_day(), connection.add_day(), connection.add_day()
        bad = replace(bad, author=uuid4().hex)
        connection.send_operations(good, bad, after)

        assert connection.receive() == ack_of(good)
        refused = [asdict(bad.id), asdict(after.id)]
        assert refused_ids(connection.receive(), "rejected") == refused
        assert other.receive() == relay_of(good)


def test_operations_of_two_replicas_cannot_be_sent_together(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        own = connection.add_day()
        other = Replica(uuid4().hex, ada.id).set_trip_field("name", "Porto", now_ms=now_ms())
        connection.send_operations(own, other)

        assert connection.receive() == ack_of(own)
        assert refused_ids(connection.receive(), "refused") == [asdict(other.id)]


HELLO = {"type": "hello", "trip_id": "ab" * 16, "version_vector": {}, "format_version": 1}


@pytest.mark.parametrize(
    "message",
    [
        "not json",
        "[" * 100_000,
        "null",
        b"\x00\x01",
        json.dumps({"type": "ops", "ops": []}),
        json.dumps({**HELLO, "trip_id": "\0"}),
        json.dumps({**HELLO, "trip_id": 7}),
        json.dumps({**HELLO, "user_id": 7}),
        json.dumps({**HELLO, "version_vector": []}),
        json.dumps({**HELLO, "version_vector": {"ab": -1}}),
        json.dumps({**HELLO, "version_vector": {"\0": 1}}),
        json.dumps({**HELLO, "version_vector": {"ab": 2**70}}),
        json.dumps({**HELLO, "format_version": "1"}),
        json.dumps({**HELLO, "format_version": 0}),
        json.dumps({**HELLO, "is_reconnect": "yes"}),
        json.dumps({"type": "vector", "version_vector": {}}),
    ],
)
def test_a_connection_that_does_not_start_with_a_hello_is_closed(
    server: Server, create_users: CreateUsers, message: str | bytes
) -> None:
    [ada] = create_users(1)
    with open_socket(server, ada.session) as socket:
        socket.send(message)
        connection = Connection(socket, Replica(uuid4().hex, ada.id))

        assert connection.receive()["code"] == "malformed"
        assert connection.is_closed_by_server()


@pytest.mark.parametrize(
    "message",
    [
        "not json",
        json.dumps(HELLO),
        json.dumps({"type": "surprise"}),
        json.dumps({"type": "ops"}),
        json.dumps({"type": "vector"}),
        json.dumps({"type": "vector", "version_vector": {"ab": "1"}}),
        json.dumps({"type": "ops", "ops": [None] * (MAX_OPERATIONS_PER_MESSAGE + 1)}),
    ],
)
def test_a_message_that_makes_no_sense_closes_the_connection(
    server: Server, create_users: CreateUsers, message: str
) -> None:
    [ada] = create_users(1)
    with join_trip(server, ada, create_trip(server, ada)) as connection:
        connection.socket.send(message)

        assert connection.receive()["code"] == "malformed"
        assert connection.is_closed_by_server()
