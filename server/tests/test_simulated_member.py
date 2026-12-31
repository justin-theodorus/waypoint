"""The simulated member of the chaos and load tests does what a real replica does."""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager, suppress
from random import Random
from typing import Any

import psycopg
import pytest
from waypoint_core import Operation, Replica
from websockets.asyncio.server import ServerConnection, serve

from ..simulation.changes import RandomChanges
from ..simulation.member import Member, MemberError, SignedInUser
from ..simulation.trips import SharedTrip, create_shared_trip, create_signed_in_users
from .conftest import Server

TIMEOUT_SECONDS = 20
MEMBERS = 4
CHANGES = 40
ADA = SignedInUser(id="ada0" * 8, email="ada@example.com", session="secret")
TRIP_ID = "0" * 32

type Answer = Callable[[ServerConnection, list[dict[str, Any]]], Awaitable[None]]


def test_members_who_edit_at_once_all_read_the_same_trip(server: Server, postgres_url: str) -> None:
    async def scenario() -> None:
        trip = await _create_trip(server, postgres_url, MEMBERS)
        members = [Member(server.url, user, trip.id) for user in trip.users]
        async with _running(*members):
            changes = [RandomChanges(Random(seed)) for seed in range(MEMBERS)]
            for _ in range(CHANGES):
                await asyncio.gather(
                    *(member.edit(change) for member, change in zip(members, changes, strict=True))
                )
            await _until(lambda: _agree(members))

        assert all(len(member.acknowledged) == CHANGES for member in members)
        [first, *others] = [member.replica.trip() for member in members]
        assert all(other == first for other in others)

    _run(scenario())


def test_what_a_member_does_offline_reaches_the_others_when_it_returns(
    server: Server, postgres_url: str
) -> None:
    async def scenario() -> None:
        trip = await _create_trip(server, postgres_url, 2)
        [away, home] = [Member(server.url, user, trip.id) for user in trip.users]
        async with _running(away, home):
            await _until(lambda: away.is_caught_up and home.is_caught_up)
            away.go_offline()
            await _until(lambda: not away.is_caught_up)
            # More than fit in one message.
            made = [await away.edit(_rename) for _ in range(150)]
            await home.edit(_rename)
            assert list(away.pending) == made

            away.go_online()
            await _until(lambda: _agree([away, home]))
            assert away.lost_connections == 0

        assert list(away.acknowledged) == made
        assert away.replica.trip() == home.replica.trip()

    _run(scenario())


def test_a_member_sends_again_what_was_not_acknowledged() -> None:
    received: list[list[int]] = []
    hellos: list[dict[str, Any]] = []

    async def answer(socket: ServerConnection, connections: list[dict[str, Any]]) -> None:
        hellos.append(connections[-1])
        # The second time it says that the first operation was stored after all.
        await _send_catch_up(socket, connections[-1], stored=len(connections) - 1)
        op_ids = _ids(json.loads(await socket.recv()))
        received.append([each["seq"] for each in op_ids])
        if len(connections) > 1:
            await _acknowledge(socket, op_ids)
            await socket.wait_closed()

    async def scenario() -> None:
        async with _fake_server(answer) as url:
            member = Member(url, ADA, TRIP_ID)
            await member.edit(_rename)
            await member.edit(_rename)
            async with _running(member):
                await _until(lambda: member.lost_connections == 1)
                member.connect_now()
                await _until(lambda: not member.pending)

    _run(scenario())
    assert received == [[1, 2], [2]]
    assert [hello["is_reconnect"] for hello in hellos] == [False, True]


def test_a_member_notices_when_an_acknowledged_operation_is_gone() -> None:
    async def answer(socket: ServerConnection, connections: list[dict[str, Any]]) -> None:
        await _send_catch_up(socket, connections[-1], stored=0)
        if len(connections) == 1:
            await _acknowledge(socket, _ids(json.loads(await socket.recv())))

    async def scenario() -> None:
        async with _fake_server(answer) as url:
            member = Member(url, ADA, TRIP_ID)
            await member.edit(_rename)
            async with _running(member):
                await _until(lambda: member.lost_connections == 1)
                member.connect_now()
                await asyncio.sleep(TIMEOUT_SECONDS)

    with pytest.raises(ExceptionGroup) as raised:
        _run(scenario())
    assert raised.group_contains(MemberError, match="acknowledged 1 .* now has only 0")


def test_a_member_does_not_go_on_after_a_refusal() -> None:
    async def answer(socket: ServerConnection, connections: list[dict[str, Any]]) -> None:
        await _send_catch_up(socket, connections[-1], stored=0)
        await socket.send(json.dumps({"type": "error", "code": "refused", "message": "No."}))
        await socket.wait_closed()

    async def scenario() -> None:
        async with _fake_server(answer) as url, _running(Member(url, ADA, TRIP_ID)):
            await asyncio.sleep(TIMEOUT_SECONDS)

    with pytest.raises(ExceptionGroup) as raised:
        _run(scenario())
    assert raised.group_contains(MemberError, match="refused")


async def _create_trip(server: Server, postgres_url: str, members: int) -> SharedTrip:
    async with await psycopg.AsyncConnection.connect(postgres_url, autocommit=True) as database:
        users = await create_signed_in_users(database, members)
        return await create_shared_trip(server.url, database, users)


@asynccontextmanager
async def _running(*members: Member) -> AsyncIterator[None]:
    async with asyncio.TaskGroup() as tasks:
        running = [tasks.create_task(member.run()) for member in members]
        yield
        for task in running:
            task.cancel()


def _run(scenario: Awaitable[None]) -> None:
    async def with_timeout() -> None:
        async with asyncio.timeout(TIMEOUT_SECONDS):
            await scenario

    asyncio.run(with_timeout())


async def _until(is_so: Callable[[], bool]) -> None:
    while True:
        if is_so():
            return
        await asyncio.sleep(0.01)


def _agree(members: Sequence[Member]) -> bool:
    [first, *others] = [member.replica.version_vector() for member in members]
    return all(other == first for other in others) and not any(each.pending for each in members)


def _rename(replica: Replica, now_ms: int) -> Operation:
    return replica.set_trip_field("name", f"Lisbon {now_ms}", now_ms=now_ms)


@asynccontextmanager
async def _fake_server(answer: Answer) -> AsyncIterator[str]:
    """A server that does what the real one does only when something goes wrong.

    The answer gets the hello of every connection so far, and the connection closes after it.
    """
    hellos: list[dict[str, Any]] = []

    async def handle(socket: ServerConnection) -> None:
        hellos.append(json.loads(await socket.recv()))
        with suppress(ConnectionError):
            await answer(socket, hellos)

    async with serve(handle, "127.0.0.1", 0) as running:
        [listener] = running.sockets
        yield f"http://127.0.0.1:{listener.getsockname()[1]}"


async def _send_catch_up(socket: ServerConnection, hello: dict[str, Any], stored: int) -> None:
    vector = {replica_id: stored for replica_id in hello["version_vector"] if stored}
    message = {"type": "catchup", "role": "editor", "ops": [], "version_vector": vector}
    await socket.send(json.dumps(message))


async def _acknowledge(socket: ServerConnection, op_ids: Sequence[dict[str, Any]]) -> None:
    await socket.send(json.dumps({"type": "ack", "op_ids": op_ids}))


def _ids(message: dict[str, Any]) -> list[dict[str, Any]]:
    return [operation["id"] for operation in message["ops"]]
