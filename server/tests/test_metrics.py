"""What the server measures, read from its metrics endpoint after real traffic."""

import json
import math
import time
from uuid import uuid4

import httpx
import psycopg
import pytest
from prometheus_client.parser import text_string_to_metric_families
from redis import Redis
from waypoint_core import Replica

from .conftest import AddMember, CreateUsers, StartServer, run_command
from .metrics_client import read_metric, read_metrics_text, start_measured, wait_for_metric
from .sync_client import TRIP, Connection, ack_of, create_trip, join_trip, open_socket, relay_of
from .test_snapshots import OPERATIONS_PER_SNAPSHOT, edit_a_lot


def test_open_rooms_and_connections_are_counted(
    start_server: StartServer, create_users: CreateUsers, add_member: AddMember
) -> None:
    server = start_measured(start_server)
    [ada, grace] = create_users(2)
    lisbon, porto = create_trip(server, ada), create_trip(server, ada)
    add_member(lisbon, grace)

    with join_trip(server, ada, lisbon), join_trip(server, ada, porto):
        with join_trip(server, grace, lisbon):
            wait_for_metric(server, "waypoint_rooms", 2)
            wait_for_metric(server, "waypoint_connections", 3)
        wait_for_metric(server, "waypoint_connections", 2)
        wait_for_metric(server, "waypoint_rooms", 2)

    wait_for_metric(server, "waypoint_rooms", 0)
    wait_for_metric(server, "waypoint_connections", 0)


def test_a_connection_that_is_turned_away_is_neither_a_room_nor_a_reconnect(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_measured(start_server)
    [ada, stranger] = create_users(2)
    trip_id = create_trip(server, ada)

    with open_socket(server, stranger.session) as socket:
        wait_for_metric(server, "waypoint_connections", 1)
        answer = Connection(socket, Replica(uuid4().hex, stranger.id)).join(
            trip_id, is_reconnect=True
        )
        assert answer["code"] == "no_access"

    wait_for_metric(server, "waypoint_connections", 0)
    wait_for_metric(server, "waypoint_rooms", 0)
    wait_for_metric(server, "waypoint_reconnects_total", 0)


def test_propagation_is_measured_for_every_other_member(
    start_server: StartServer, create_users: CreateUsers, add_member: AddMember
) -> None:
    server = start_measured(start_server)
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)

    started = time.monotonic()
    with (
        join_trip(server, ada, trip_id) as author,
        join_trip(server, ada, trip_id) as elsewhere,
        join_trip(server, grace, trip_id) as other,
    ):
        for _ in range(3):
            # Sent together, so they count once.
            days = author.add_day(), author.add_day()
            author.send_operations(*days)
            assert author.receive() == ack_of(*days)
            assert elsewhere.receive() == other.receive() == relay_of(*days)

        wait_for_metric(server, "waypoint_propagation_seconds_count", 6, path="same_server")
    total = read_metric(server, "waypoint_propagation_seconds_sum", {"path": "same_server"})
    assert 0 < total < 6 * (time.monotonic() - started)
    wait_for_metric(server, "waypoint_propagation_seconds_count", 0, path="redis")


def test_propagation_through_redis_is_measured_where_it_arrives(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    here, there = start_measured(start_server), start_measured(start_server)
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with join_trip(here, ada, trip_id) as author, join_trip(there, ada, trip_id) as other:
        day = author.add_day()
        author.send_operations(day)
        assert other.receive() == relay_of(day)

        wait_for_metric(there, "waypoint_propagation_seconds_count", 1, path="redis")
        for path in ("same_server", "redis"):
            wait_for_metric(here, "waypoint_propagation_seconds_count", 0, path=path)
    assert read_metric(there, "waypoint_propagation_seconds_sum", {"path": "redis"}) > 0


def test_operations_from_an_earlier_version_of_the_server_arrive_unmeasured(
    start_server: StartServer, create_users: CreateUsers, redis_url: str
) -> None:
    """It does not say when it received them. Both run side by side during an update."""
    server = start_measured(start_server)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    relay = {"type": "ops", "ops": []}
    message = {"server": "x", "type": "relay", "trip_id": trip_id, "text": json.dumps(relay)}

    with join_trip(server, ada, trip_id) as connection, Redis.from_url(redis_url) as redis:
        redis.publish("waypoint:servers", json.dumps(message))

        assert connection.receive() == relay
        wait_for_metric(server, "waypoint_propagation_seconds_count", 0, path="redis")


def test_only_replicas_that_come_back_count_as_reconnects(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_measured(start_server)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with join_trip(server, ada, trip_id) as connection:
        assert read_metric(server, "waypoint_reconnects_total", {}) == 0
    for _ in range(2):
        with join_trip(server, ada, trip_id, connection.replica, is_reconnect=True):
            pass

    wait_for_metric(server, "waypoint_reconnects_total", 2)


def test_operations_from_postgres_are_counted_by_why_the_replica_lacked_them(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_measured(start_server, WAYPOINT_COMPARE_INTERVAL_SECONDS="1")
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    name = "waypoint_caught_up_operations_total"

    with join_trip(server, ada, trip_id) as author:
        days = [author.add_day() for _ in range(3)]
        author.send_operations(*days)
        assert author.receive() == ack_of(*days)
        created = read_metric(server, name, {"reason": "open"})
        for reason in ("reconnect", "comparison"):
            wait_for_metric(server, name, 0, reason=reason)

        lacking = {**author.replica.version_vector(), days[0].id.replica_id: 2}
        # As if the first two had got through, and a message with the third had been lost.
        assert author.receive_any()["type"] == "vector"
        author.send({"type": "vector", "version_vector": lacking})
        assert author.receive() == relay_of(days[2])
    with join_trip(server, ada, trip_id):
        pass
    for _ in range(2):
        with join_trip(server, ada, trip_id, is_reconnect=True):
            pass
    with join_trip(server, ada, trip_id, author.replica, is_reconnect=True):
        pass

    wait_for_metric(server, name, 1, reason="comparison")
    wait_for_metric(server, name, created + (created + 3), reason="open")
    wait_for_metric(server, name, 2 * (created + 3), reason="reconnect")


def test_operations_in_a_snapshot_count_as_caught_up(
    start_server: StartServer, create_users: CreateUsers, server_env: dict[str, str]
) -> None:
    server = start_measured(start_server)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as behind:
        pass
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author)
    run_command(server_env, "build-snapshot", trip_id)

    with open_socket(server, ada.session) as socket:
        answer = Connection(socket, behind.replica).join(trip_id, is_reconnect=True)

    assert "snapshot" in answer
    lacked = OPERATIONS_PER_SNAPSHOT
    wait_for_metric(server, "waypoint_caught_up_operations_total", lacked, reason="reconnect")


def test_the_size_of_the_operation_log_is_measured(
    start_server: StartServer, create_users: CreateUsers, postgres_url: str
) -> None:
    server = start_measured(start_server)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        days = [author.add_day() for _ in range(5)]
        author.send_operations(*days)
        assert author.receive() == ack_of(*days)
    with psycopg.connect(postgres_url) as postgres:
        row = postgres.execute("SELECT count(*) FROM operations").fetchone()
    assert row is not None

    wait_for_metric(server, "waypoint_operation_log_operations", row[0])
    assert read_metric(server, "waypoint_operation_log_bytes", {}) > 0


def test_the_size_of_the_operation_log_is_unknown_without_postgres(
    start_server: StartServer,
) -> None:
    server = start_measured(
        start_server, WAYPOINT_DATABASE_URL="postgresql://waypoint@127.0.0.1:1/waypoint"
    )

    value = read_metric(server, "waypoint_operation_log_operations", {})

    assert math.isnan(value), "it must not look like an empty log"


def test_metrics_name_nobody_and_no_trip(
    start_server: StartServer, create_users: CreateUsers, add_member: AddMember
) -> None:
    server = start_measured(start_server)
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    name = {"display_name": "Countess"}
    response = server.client(ada).put(f"/api/users/{ada.id}/display-name", json=name)
    assert response.status_code == 200
    with join_trip(server, ada, trip_id) as author, join_trip(server, grace, trip_id) as other:
        day = author.add_day()
        author.send_operations(day)
        assert other.receive() == relay_of(day)
        wait_for_metric(server, "waypoint_propagation_seconds_count", 1, path="same_server")

        text = read_metrics_text(server)

    private = [trip_id, day.id.replica_id, TRIP["name"], TRIP["destination"], "Countess"]
    for user in (ada, grace):
        private += [user.id, user.email, user.email.partition("@")[0], user.session]
    assert [value for value in private if value in text] == []
    labels = {
        (name, value)
        for family in text_string_to_metric_families(text)
        if family.name.startswith("waypoint_")
        for sample in family.samples
        for name, value in sample.labels.items()
        if name != "le"
    }
    assert labels == {
        *(("path", path) for path in ("same_server", "redis")),
        *(("reason", reason) for reason in ("open", "reconnect", "comparison")),
    }


def test_metrics_are_served_only_at_an_address_of_their_own(start_server: StartServer) -> None:
    server = start_measured(start_server)
    unmeasured = start_server()

    for each in (server, unmeasured):
        assert httpx.get(f"{each.url}/metrics").status_code == 404
    assert "Metrics are served" not in unmeasured.log.read_text()


@pytest.mark.parametrize("address", ["9464", "localhost", ":9464", "localhost:port", "a:70000"])
def test_an_unusable_address_is_refused_at_the_start(
    start_server: StartServer, address: str
) -> None:
    with pytest.raises(pytest.fail.Exception, match="WAYPOINT_METRICS_ADDRESS must"):
        start_server(WAYPOINT_METRICS_ADDRESS=address)
