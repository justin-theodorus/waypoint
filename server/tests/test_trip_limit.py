"""How many operations a trip can have (ADR 0034)."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from uuid import uuid4

import psycopg
import pytest
from waypoint_core import Operation, Replica
from waypoint_server.history import (
    MAX_TRIP_OPERATIONS,
    RejectedError,
    append_operations,
    count_operations,
)
from waypoint_server.users import User

from ..simulation.long_trip import lengthen
from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer
from .sync_client import Connection, ack_of, create_trip, join_trip, now_ms, relay_of

FULL = {"type": "error", "code": "rejected", "reason": "trip_full", "message": "The trip is full."}


def fill(postgres_url: str, trip_id: str, user: SignedInUser, room: int) -> None:
    """Leave room for only this many more operations."""

    async def run() -> None:
        async with await psycopg.AsyncConnection.connect(postgres_url) as database:
            member = User(id=user.id, email=user.email)
            await lengthen(database, trip_id, member, MAX_TRIP_OPERATIONS - room)

    asyncio.run(run())


def count_stored(postgres_url: str, trip_id: str) -> int:
    with psycopg.connect(postgres_url) as postgres:
        row = postgres.execute(
            "SELECT count(*) FROM operations WHERE trip_id = %s", [trip_id]
        ).fetchone()
    assert row is not None
    return int(row[0])


def rename(connection: Connection, count: int) -> list[Operation]:
    return [
        connection.replica.set_trip_field("name", f"Name {number}", now_ms=now_ms())
        for number in range(count)
    ]


def full(*operations: Operation) -> dict[str, object]:
    return {**FULL, "op_ids": [asdict(each.id) for each in operations]}


def test_a_trip_takes_operations_until_it_is_full(
    server: Server, postgres_url: str, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    fill(postgres_url, trip_id, ada, room=2)
    with join_trip(server, ada, trip_id) as author, join_trip(server, ada, trip_id) as other:
        first, second, third, fourth = rename(author, 4)

        author.send_operations(first, second, third)
        assert author.receive() == ack_of(first, second)
        assert author.receive() == full(third)
        assert other.receive() == relay_of(first, second)

        # The next message was on its way already. Nothing is wrong with the replica either.
        author.send_operations(fourth)
        assert author.receive() == full(fourth)
        # An acknowledgement may have been lost.
        author.send_operations(first, second)
        assert author.receive() == ack_of(first, second)
    assert count_stored(postgres_url, trip_id) == MAX_TRIP_OPERATIONS


def test_everyone_can_use_a_full_trip_except_for_changing_it(
    server: Server, postgres_url: str, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace, vera] = create_users(3)
    trip_id = create_trip(server, ada)
    for user in (grace, vera):
        add_member(trip_id, user)
    fill(postgres_url, trip_id, ada, room=0)
    owner = server.client(ada)

    for user in (ada, grace, vera):
        with join_trip(server, user, trip_id) as connection:
            vector = connection.replica.version_vector()
            assert count_operations(vector) == MAX_TRIP_OPERATIONS
            assert connection.replica.trip().name == "Lisbon with friends"
        [listed] = server.client(user).get("/api/trips").json()
        assert listed["id"] == trip_id

    members = f"/api/trips/{trip_id}/members"
    assert owner.patch(f"{members}/{grace.id}", json={"role": "viewer"}).status_code == 204
    with join_trip(server, grace, trip_id) as connection:
        assert connection.role == "viewer"
    assert owner.delete(f"{members}/{vera.id}").status_code == 204
    assert server.client(vera).get("/api/trips").json() == []
    assert owner.delete(f"/api/trips/{trip_id}").status_code == 204
    for user in (ada, grace):
        assert server.client(user).get("/api/trips").json() == []


def test_servers_do_not_pass_the_limit_together(
    start_server: StartServer, postgres_url: str, create_users: CreateUsers
) -> None:
    servers = start_server(), start_server()
    [ada] = create_users(1)
    trip_id = create_trip(servers[0], ada)
    room, writers, each = 50, 8, 25
    fill(postgres_url, trip_id, ada, room)

    def write(number: int) -> int:
        """Returns how many were accepted."""
        replica = Replica(uuid4().hex, ada.id)
        with join_trip(servers[number % 2], ada, trip_id, replica) as connection:
            operations = rename(connection, each)
            accepted = 0
            for operation in operations:
                connection.send_operations(operation)
            for operation in operations:
                while (answer := connection.receive())["type"] == "ops":
                    pass
                if answer["type"] == "ack":
                    accepted += 1
                else:
                    assert answer == full(operation)
            return accepted

    with ThreadPoolExecutor(writers) as pool:
        accepted = sum(pool.map(write, range(writers)))

    assert accepted == room
    assert count_stored(postgres_url, trip_id) == MAX_TRIP_OPERATIONS


def test_a_server_that_hangs_while_storing_does_not_make_a_trip_too_large(
    server: Server,
    postgres_url: str,
    create_users: CreateUsers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One that found the trip far from its limit must be done before it can become full."""
    monkeypatch.setattr("waypoint_server.history.MAX_TRIP_OPERATIONS", 400)
    monkeypatch.setattr("waypoint_server.history.NEARLY_FULL_OPERATIONS", 100)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    asyncio.run(_race_with_a_slow_writer(postgres_url, trip_id, ada))

    assert count_stored(postgres_url, trip_id) == 400


def test_only_those_who_add_to_a_nearly_full_trip_wait_for_each_other(
    server: Server,
    postgres_url: str,
    create_users: CreateUsers,
    add_member: AddMember,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Or a viewer who sends again and again could keep the others from changing the trip."""
    monkeypatch.setattr("waypoint_server.history.NEARLY_FULL_OPERATIONS", 100)
    [ada, vera] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, vera, role="viewer")

    asyncio.run(_add_nothing_next_to_a_writer(postgres_url, trip_id, ada, vera))


async def _add_nothing_next_to_a_writer(
    postgres_url: str, trip_id: str, editor: SignedInUser, viewer: SignedInUser
) -> None:
    ada, vera = (User(id=user.id, email=user.email) for user in (editor, viewer))
    stored, rejected = (
        [replica.set_trip_field("name", "Porto", now_ms=now_ms()) for _ in range(60)]
        for replica in (Replica(uuid4().hex, editor.id), Replica(uuid4().hex, viewer.id))
    )
    async with (
        await psycopg.AsyncConnection.connect(postgres_url) as writer,
        await psycopg.AsyncConnection.connect(postgres_url, autocommit=True) as other,
    ):
        await append_operations(other, trip_id, ada, stored)
        async with writer.transaction(), asyncio.timeout(5):
            one = Replica(uuid4().hex, ada.id).set_trip_field("name", "Faro", now_ms=now_ms())
            await append_operations(writer, trip_id, ada, [one])

            assert (await append_operations(other, trip_id, ada, stored)).stored_count == 60
            answer = await append_operations(other, trip_id, vera, rejected)
            assert isinstance(answer.refusal, RejectedError)
            assert answer.refusal.reason is None


def test_a_server_that_stalls_does_not_stop_the_others_for_long(
    server: Server,
    postgres_url: str,
    create_users: CreateUsers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("waypoint_server.history.NEARLY_FULL_OPERATIONS", 50)
    monkeypatch.setattr("waypoint_server.history.STALLED_AFTER_MS", 500)
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    before = count_stored(postgres_url, trip_id)

    asyncio.run(_append_next_to_a_stalled_writer(postgres_url, trip_id, ada))

    assert count_stored(postgres_url, trip_id) == before + 60


async def _append_next_to_a_stalled_writer(
    postgres_url: str, trip_id: str, user: SignedInUser
) -> None:
    member = User(id=user.id, email=user.email)
    stalled_ones, others = (
        [replica.set_trip_field("name", "Porto", now_ms=now_ms()) for _ in range(60)]
        for replica in (Replica(uuid4().hex, user.id), Replica(uuid4().hex, user.id))
    )

    async def stall(stalled: psycopg.AsyncConnection, other: psycopg.AsyncConnection) -> None:
        async with stalled.transaction():
            await append_operations(stalled, trip_id, member, stalled_ones)
            async with asyncio.timeout(5):
                await append_operations(other, trip_id, member, others)

    async with (
        await psycopg.AsyncConnection.connect(postgres_url, autocommit=True) as stalled,
        await psycopg.AsyncConnection.connect(postgres_url, autocommit=True) as other,
    ):
        with pytest.raises(psycopg.Error):
            await stall(stalled, other)


async def _race_with_a_slow_writer(postgres_url: str, trip_id: str, user: SignedInUser) -> None:
    member = User(id=user.id, email=user.email)

    def make() -> list[Operation]:
        replica = Replica(uuid4().hex, user.id)
        return [replica.set_trip_field("name", "Porto", now_ms=now_ms()) for _ in range(90)]

    async def append_others(database: psycopg.AsyncConnection) -> None:
        for _ in range(4):
            await append_operations(database, trip_id, member, make())

    async with (
        await psycopg.AsyncConnection.connect(postgres_url) as slow,
        await psycopg.AsyncConnection.connect(postgres_url, autocommit=True) as fast,
    ):
        async with slow.transaction():
            # Not committed until the end of this block.
            assert (await append_operations(slow, trip_id, member, make())).stored_count == 90
            others = asyncio.create_task(append_others(fast))
            await asyncio.sleep(0.5)
            assert not others.done()
        await others
