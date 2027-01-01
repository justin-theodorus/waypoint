"""Members of one trip on different sync servers, with and without Redis between them."""

import contextlib
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from uuid import uuid4

import psycopg
import pytest
from redis import Redis
from waypoint_core import Operation, Replica, operation_to_json
from websockets.exceptions import ConnectionClosed

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer
from .sync_client import (
    Connection,
    ack_of,
    create_trip,
    end_blocked_connection,
    join_trip,
    relay_of,
)

UNREACHABLE_REDIS = "redis://127.0.0.1:1"
EDITORS_PER_SERVER = 2


@pytest.fixture
def servers(start_server: StartServer) -> tuple[Server, Server]:
    """They have only Redis between them, because they would not compare with Postgres in time."""
    both = start_server(), start_server()
    for server in both:
        server.wait_for_log("Messages from other servers get through")
    return both


@pytest.fixture
def servers_without_redis(start_server: StartServer) -> tuple[Server, Server]:
    env = {"WAYPOINT_REDIS_URL": UNREACHABLE_REDIS, "WAYPOINT_COMPARE_INTERVAL_SECONDS": "1"}
    return start_server(**env), start_server(**env)


def test_members_on_different_servers_edit_a_trip_live(
    servers: tuple[Server, Server], create_users: CreateUsers, add_member: AddMember
) -> None:
    here, there = servers
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with join_trip(here, ada, trip_id) as author, join_trip(there, grace, trip_id) as other:
        for writer, reader in [(author, other), (other, author)] * 3:
            day = writer.add_day()
            writer.send_operations(day)
            # Once each, so the writer's own server does not relay it again.
            assert writer.receive() == ack_of(day)
            assert reader.receive() == relay_of(day)
        assert author.replica.trip() == other.replica.trip()


def test_operations_from_another_server_stay_on_their_own_trip(
    servers: tuple[Server, Server], create_users: CreateUsers
) -> None:
    here, there = servers
    [ada] = create_users(1)
    lisbon, porto = create_trip(here, ada), create_trip(here, ada)

    with (
        join_trip(here, ada, lisbon) as in_lisbon,
        join_trip(here, ada, porto) as in_porto,
        join_trip(there, ada, porto) as watcher,
    ):
        for connection in (in_lisbon, in_porto):
            day = connection.add_day()
            connection.send_operations(day)
            assert connection.receive() == ack_of(day)

        assert watcher.receive() == relay_of(day)


def test_a_message_that_a_server_cannot_read_does_not_end_the_link(
    servers: tuple[Server, Server], create_users: CreateUsers, redis_url: str
) -> None:
    """A server of another version may send some during an update."""
    here, there = servers
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)
    with Redis.from_url(redis_url) as redis:
        for message in (
            "not json",
            "[]",
            "{}",
            '{"server": "x", "type": "surprise"}',
            b"\xff",
            "[" * 100_000,
        ):
            assert redis.publish("waypoint:servers", message) >= len(servers)

    with join_trip(here, ada, trip_id) as author, join_trip(there, ada, trip_id) as other:
        day = author.add_day()
        author.send_operations(day)

        assert other.receive() == relay_of(day)


def test_without_redis_members_on_different_servers_catch_up(
    servers_without_redis: tuple[Server, Server], create_users: CreateUsers, add_member: AddMember
) -> None:
    here, there = servers_without_redis
    [ada, vera] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, vera, "viewer")

    with join_trip(here, ada, trip_id) as author, join_trip(there, vera, trip_id) as viewer:
        for _ in range(2):
            days = [author.add_day(), author.add_day()]
            author.send_operations(*days)
            assert author.receive() == ack_of(*days)

            assert viewer.receive() == relay_of(*days)
        assert viewer.replica.trip() == author.replica.trip()


def test_a_replica_gets_what_it_is_missing_once_each_time_it_is_told(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_server(WAYPOINT_COMPARE_INTERVAL_SECONDS="1")
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        nothing = {"type": "vector", "version_vector": {}}
        # Too early, so there is no answer.
        connection.send(nothing)
        days = [connection.add_day(), connection.add_day()]
        connection.send_operations(*days)
        assert connection.receive() == ack_of(*days)

        everything = connection.replica.version_vector()
        assert connection.receive_any() == {"type": "vector", "version_vector": everything}
        lacking = {**everything, days[0].id.replica_id: 1}
        for _ in range(3):
            connection.send({"type": "vector", "version_vector": lacking})
        following = connection.add_day()
        connection.send_operations(following)

        assert connection.receive() == relay_of(days[1])
        assert connection.receive() == ack_of(following)


@pytest.mark.parametrize("has_redis", [True, False])
def test_a_new_role_applies_on_every_server(
    has_redis: bool,
    request: pytest.FixtureRequest,
    create_users: CreateUsers,
    add_member: AddMember,
) -> None:
    here, there = request.getfixturevalue("servers" if has_redis else "servers_without_redis")
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)
    member = f"/api/trips/{trip_id}/members/{grace.id}"

    with join_trip(there, grace, trip_id) as connection:
        for role in ("viewer", "editor"):
            assert here.client(ada).patch(member, json={"role": role}).status_code == 204

            assert connection.receive() == {"type": "role", "role": role}


@pytest.mark.parametrize("has_redis", [True, False])
def test_removing_someone_ends_their_connections_on_every_server(
    has_redis: bool,
    request: pytest.FixtureRequest,
    create_users: CreateUsers,
    add_member: AddMember,
) -> None:
    here, there = request.getfixturevalue("servers" if has_redis else "servers_without_redis")
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with join_trip(there, ada, trip_id) as staying, join_trip(there, grace, trip_id) as former:
        response = here.client(ada).delete(f"/api/trips/{trip_id}/members/{grace.id}")
        assert response.status_code == 204

        assert former.receive()["code"] == "no_access"
        assert former.is_closed_by_server()
        day = staying.add_day()
        staying.send_operations(day)
        assert staying.receive() == ack_of(day)


@pytest.mark.parametrize("has_redis", [True, False])
def test_a_deleted_trip_stops_syncing_on_every_server(
    has_redis: bool,
    request: pytest.FixtureRequest,
    create_users: CreateUsers,
    add_member: AddMember,
) -> None:
    here, there = request.getfixturevalue("servers" if has_redis else "servers_without_redis")
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with join_trip(there, ada, trip_id) as owner, join_trip(there, grace, trip_id) as editor:
        assert here.client(ada).delete(f"/api/trips/{trip_id}").status_code == 204

        for connection in (owner, editor):
            assert connection.receive()["code"] == "no_access"
            assert connection.is_closed_by_server()


@pytest.mark.parametrize("has_redis", [True, False])
def test_signing_out_ends_the_connections_of_the_session_on_every_server(
    has_redis: bool,
    request: pytest.FixtureRequest,
    create_users: CreateUsers,
    add_member: AddMember,
) -> None:
    here, there = request.getfixturevalue("servers" if has_redis else "servers_without_redis")
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with join_trip(there, ada, trip_id) as staying, join_trip(there, grace, trip_id) as leaving:
        assert here.client(grace).delete("/api/sign-in").status_code == 204

        assert leaving.receive()["code"] == "signed_out"
        assert leaving.is_closed_by_server()
        day = staying.add_day()
        staying.send_operations(day)
        assert staying.receive() == ack_of(day)


def test_a_lost_removal_is_found_without_help_from_the_replica(
    start_server: StartServer, create_users: CreateUsers, add_member: AddMember, postgres_url: str
) -> None:
    server = start_server(WAYPOINT_COMPARE_INTERVAL_SECONDS="1")
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)

    with join_trip(server, grace, trip_id) as former:
        # Without telling the server, as if the notice from another one had been lost.
        with psycopg.connect(postgres_url) as postgres:
            postgres.execute("DELETE FROM members WHERE user_id = %s", [grace.id])

        assert former.receive()["code"] == "no_access"
        assert former.is_closed_by_server()


def test_everyone_catches_up_again_when_storing_fails_on_another_server(
    servers: tuple[Server, Server], create_users: CreateUsers, postgres_url: str
) -> None:
    here, there = servers
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)
    with (
        join_trip(here, ada, trip_id) as author,
        join_trip(there, ada, trip_id) as other,
        psycopg.connect(postgres_url, autocommit=True) as postgres,
    ):
        with postgres.transaction():
            postgres.execute("SELECT FROM members WHERE trip_id = %s FOR UPDATE", [trip_id])
            author.send_operations(author.add_day())
            end_blocked_connection(postgres)

        assert author.is_closed_by_server()
        assert other.is_closed_by_server()


def test_members_of_a_killed_server_carry_on_at_another_without_losing_anything(
    servers: tuple[Server, Server], create_users: CreateUsers, postgres_url: str
) -> None:
    killed, other = servers
    [ada] = create_users(1)
    trip_id = create_trip(killed, ada)
    editors = [
        _Editor(server, ada, trip_id) for server in servers for _ in range(EDITORS_PER_SERVER)
    ]

    with ThreadPoolExecutor(max_workers=len(editors)) as pool:
        editing = [pool.submit(editor.edit, fallback=other) for editor in editors]
        while len(editors[0].acknowledged) < _Editor.EDITS // 3:
            time.sleep(0.01)
        killed.kill()
        for each in editing:
            each.result()

    with join_trip(other, ada, trip_id) as connection:
        opened = connection.replica.version_vector()
    with psycopg.connect(postgres_url) as postgres:
        rows = postgres.execute(
            "SELECT operation FROM operations WHERE trip_id = %s", [trip_id]
        ).fetchall()
    stored = [operation for (operation,) in rows]
    acknowledged = [operation for editor in editors for operation in editor.acknowledged]
    assert len(acknowledged) == len(editors) * _Editor.EDITS
    for operation in acknowledged:
        assert operation_to_json(operation) in stored
        assert opened[operation.id.replica_id] >= operation.id.seq


class _Editor:
    """Adds days one by one. When its server dies it reconnects to another and goes on."""

    EDITS = 150

    def __init__(self, server: Server, user: SignedInUser, trip_id: str) -> None:
        self._server = server
        self._user = user
        self._trip_id = trip_id
        self._replica = Replica(uuid4().hex, user.id)
        self._pending: list[Operation] = []
        self.acknowledged: list[Operation] = []

    def edit(self, fallback: Server) -> None:
        for server in (self._server, fallback):
            with contextlib.suppress(ConnectionClosed):
                self._edit_on(server)
        assert not self._pending

    def _edit_on(self, server: Server) -> None:
        with join_trip(server, self._user, self._trip_id, self._replica) as connection:
            self._send_pending(connection)
            while len(self.acknowledged) < self.EDITS:
                self._pending.append(connection.add_day())
                self._send_pending(connection)

    def _send_pending(self, connection: Connection) -> None:
        if not self._pending:
            return
        connection.send_operations(*self._pending)
        while (message := connection.receive())["type"] != "ack":
            assert message["type"] == "ops"
        assert message["op_ids"] == [asdict(each.id) for each in self._pending]
        self.acknowledged += self._pending
        self._pending = []
