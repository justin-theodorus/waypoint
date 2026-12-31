"""Apps that know only older operation formats, and operations in formats newer than an app's."""

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from psycopg.types.json import Jsonb
from redis import Redis
from waypoint_core import FORMAT_VERSION, Operation, Replica, operation_from_json, operation_to_json

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer
from .sync_client import Connection, ack_of, create_trip, join_trip, now_ms, open_socket, relay_of

FORMATS = Path(__file__).parents[2] / "core/vectors/formats"


def read_format(path: Path, replica_id: str, author: str) -> list[Operation]:
    """The operations of the file, as if this replica had made them."""
    text = path.read_text(encoding="utf-8")
    vector = json.loads(text.replace('"a1"', f'"{replica_id}"').replace('"a11ce0"', f'"{author}"'))
    values = [*vector["start_from"]["operations"]]
    for step in vector["steps"]:
        values += step["receive"]
    return list(map(operation_from_json, values))


def store_newer_operation(postgres_url: str, trip_id: str, author: SignedInUser) -> dict[str, Any]:
    """Store an operation in a format that does not exist yet."""
    replica_id = uuid4().hex
    operation = {
        "format_version": FORMAT_VERSION + 1,
        "id": {"replica_id": replica_id, "seq": 1},
        "change": "in some other form",
    }
    with psycopg.connect(postgres_url) as postgres:
        postgres.execute(
            """
            INSERT INTO replicas (trip_id, replica_id, user_id, last_seq) VALUES (%s, %s, %s, 1)
            """,
            [trip_id, replica_id, author.id],
        )
        postgres.execute(
            """
            INSERT INTO operations (trip_id, replica_id, seq, operation) VALUES (%s, %s, 1, %s)
            """,
            [trip_id, replica_id, Jsonb(operation)],
        )
    return operation


def assert_asked_to_update(connection: Connection) -> None:
    message = connection.receive()
    assert (message["type"], message.get("code")) == ("error", "update_needed"), message


@pytest.mark.parametrize("path", sorted(FORMATS.iterdir()), ids=lambda path: path.stem)
def test_every_format_there_has_been_is_accepted(
    server: Server, create_users: CreateUsers, path: Path
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        operations = read_format(path, uuid4().hex, ada.id)
        author.replica.receive(operations)

        author.send_operations(*operations)

        assert author.receive() == ack_of(*operations)
    with join_trip(server, ada, trip_id) as later:
        assert later.replica.trip() == author.replica.trip()
        assert later.replica.version_vector() == author.replica.version_vector()


def test_an_outdated_app_can_send_what_is_pending_and_gets_nothing_newer(
    server: Server, create_users: CreateUsers, add_member: AddMember, postgres_url: str
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    with join_trip(server, ada, trip_id) as before:
        replica = before.replica
        pending = before.add_day()
        with join_trip(server, grace, trip_id) as other:
            readable = other.add_day()
            other.send_operations(readable)
            assert other.receive() == ack_of(readable)
    store_newer_operation(postgres_url, trip_id, grace)

    with open_socket(server, ada.session) as socket:
        connection = Connection(socket, replica)
        answer = connection.join(trip_id)
        assert answer["type"] == "catchup"
        # Not even what it could read, because the trip would be shown halfway.
        assert answer["ops"] == []
        assert "snapshot" not in answer
        assert_asked_to_update(connection)
        connection.send_operations(pending)

        assert connection.receive() == ack_of(pending)


def test_an_open_connection_gets_no_more_once_something_is_newer(
    start_server: StartServer, create_users: CreateUsers, postgres_url: str
) -> None:
    server = start_server(WAYPOINT_COMPARE_INTERVAL_SECONDS="1")
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        store_newer_operation(postgres_url, trip_id, ada)

        assert_asked_to_update(connection)
        with open_socket(server, ada.session) as socket:
            other = Connection(socket, Replica(uuid4().hex, ada.id))
            other.join(trip_id)
            assert_asked_to_update(other)
            name = other.replica.set_trip_field("name", "Porto", now_ms=now_ms())
            other.send_operations(name)
            assert other.receive() == ack_of(name)
        # Of the changes by others in between it hears nothing.
        day = connection.add_day()
        connection.send_operations(day)
        assert connection.receive_any() == ack_of(day)


def test_a_newer_operation_from_another_server_is_not_passed_on(
    start_server: StartServer, create_users: CreateUsers, redis_url: str
) -> None:
    server = start_server()
    server.wait_for_log("Messages from other servers get through")
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with (
        join_trip(server, ada, trip_id) as connection,
        join_trip(server, ada, trip_id) as sender,
        Redis.from_url(redis_url) as redis,
    ):
        for format_version in (FORMAT_VERSION, FORMAT_VERSION + 1):
            day = connection.add_day()
            message = {
                "server": "another",
                "type": "relay",
                "trip_id": trip_id,
                "text": json.dumps(relay_of(day)),
                "format_version": format_version,
            }
            redis.publish("waypoint:servers", json.dumps(message))
            if format_version == FORMAT_VERSION:
                assert connection.receive() == relay_of(day)
        assert_asked_to_update(connection)

        own = sender.add_day()
        sender.send_operations(own)
        # It was asked to update too, before its own operation was accepted.
        assert sender.receive()["type"] == "ops"
        assert_asked_to_update(sender)
        assert sender.receive() == ack_of(own)


def test_a_snapshot_in_a_newer_format_is_left_out_if_the_operations_are_readable(
    start_server: StartServer, create_users: CreateUsers, postgres_url: str
) -> None:
    server = start_server()
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        for _ in range(5):
            operations = [
                author.replica.set_trip_field("name", f"Trip {number}", now_ms=number)
                for number in range(100)
            ]
            author.send_operations(*operations)
            assert author.receive() == ack_of(*operations)
        expected = author.replica.trip()
    with psycopg.connect(postgres_url, autocommit=True) as postgres:
        for _ in range(100):
            built = postgres.execute(
                """
                UPDATE snapshots
                SET snapshot = jsonb_set(snapshot::jsonb, '{format_version}', to_jsonb(%s::int))
                WHERE trip_id = %s
                """,
                [FORMAT_VERSION + 1, trip_id],
            ).rowcount
            if built:
                break
            postgres.execute("SELECT pg_sleep(0.1)")
        assert built

    with open_socket(server, ada.session) as socket:
        connection = Connection(socket, Replica(uuid4().hex, ada.id))
        answer = connection.join(trip_id)

    assert "snapshot" not in answer
    assert connection.replica.trip() == expected
    assert operation_to_json(operations[-1]) in answer["ops"]
