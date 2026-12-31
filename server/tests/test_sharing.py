import json
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from typing import Any
from uuid import uuid4

import httpx
import psycopg
import pytest
from waypoint_core import Replica

from .conftest import CreateUsers, Server, SignedInUser
from .sync_client import (
    ANSWER_TIMEOUT_SECONDS,
    Connection,
    ack_of,
    create_trip,
    join_trip,
    open_socket,
    relay_of,
)

DAY_SECONDS = 24 * 60 * 60


def create_invite(
    server: Server, owner: SignedInUser, trip_id: str, role: str = "editor", **body: Any
) -> dict[str, Any]:
    response = server.client(owner).post(
        f"/api/trips/{trip_id}/invites",
        json={"role": role, "lifetime_seconds": DAY_SECONDS, **body},
    )
    assert response.status_code == 201, response.text
    invite: dict[str, Any] = response.json()
    return invite


def accept(server: Server, user: SignedInUser | None, token: str) -> httpx.Response:
    return server.client(user).post(
        "/api/invites/accept",
        # Not json=, which cannot send every token that a faulty client can.
        content=json.dumps({"token": token}),
        headers={"Content-Type": "application/json"},
    )


def add_by_invite(
    server: Server, owner: SignedInUser, trip_id: str, user: SignedInUser, role: str = "editor"
) -> None:
    token = create_invite(server, owner, trip_id, role)["token"]
    assert accept(server, user, token).status_code == 200


def change_role(
    server: Server, owner: SignedInUser, trip_id: str, user: SignedInUser, role: str
) -> None:
    response = server.client(owner).patch(
        f"/api/trips/{trip_id}/members/{user.id}", json={"role": role}
    )
    assert response.status_code == 204, response.text


def remove(server: Server, owner: SignedInUser, trip_id: str, user: SignedInUser) -> None:
    response = server.client(owner).delete(f"/api/trips/{trip_id}/members/{user.id}")
    assert response.status_code == 204, response.text


def roles(server: Server, owner: SignedInUser, trip_id: str) -> dict[str, str]:
    members = server.client(owner).get(f"/api/trips/{trip_id}/members").json()
    return {member["id"]: member["role"] for member in members}


@pytest.mark.parametrize("role", ["editor", "viewer"])
def test_an_invite_link_makes_whoever_opens_it_a_member(
    server: Server, create_users: CreateUsers, role: str
) -> None:
    [ada, grace, joan] = create_users(3)
    trip_id = create_trip(server, ada)
    token = create_invite(server, ada, trip_id, role)["token"]

    for user in (grace, joan):
        response = accept(server, user, token)

        assert (response.status_code, response.json()) == (200, {"trip_id": trip_id})
        with join_trip(server, user, trip_id) as connection:
            assert connection.role == role
    assert roles(server, ada, trip_id) == {ada.id: "owner", grace.id: role, joan.id: role}


def test_opening_a_link_requires_signing_in(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    token = create_invite(server, ada, create_trip(server, ada))["token"]

    assert accept(server, None, token).status_code == 401


def test_a_link_stops_working_when_it_expires(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    token = create_invite(server, ada, trip_id, lifetime_seconds=1)["token"]
    time.sleep(1.1)

    assert accept(server, grace, token).status_code == 404
    assert server.client(ada).get(f"/api/trips/{trip_id}/invites").json() == []
    assert roles(server, ada, trip_id) == {ada.id: "owner"}


def test_a_link_stops_working_when_it_is_revoked(server: Server, create_users: CreateUsers) -> None:
    [ada, grace, joan] = create_users(3)
    trip_id = create_trip(server, ada)
    revoked = create_invite(server, ada, trip_id)
    kept = create_invite(server, ada, trip_id)
    client = server.client(ada)

    response = client.delete(f"/api/trips/{trip_id}/invites/{revoked['id']}")

    assert response.status_code == 204
    assert accept(server, grace, revoked["token"]).status_code == 404
    assert accept(server, joan, kept["token"]).status_code == 200


def test_the_owner_sees_open_links_without_their_secret(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    invite = create_invite(server, ada, trip_id, "viewer")

    listed = server.client(ada).get(f"/api/trips/{trip_id}/invites").json()

    assert listed == [{key: invite[key] for key in ("id", "role", "expires_at")}]


@pytest.mark.parametrize("token", ["", "made-up", "\0", "\ud800", "x" * 10_000])
def test_a_made_up_link_does_not_work(
    server: Server, create_users: CreateUsers, token: str
) -> None:
    [eve] = create_users(1)

    assert accept(server, eve, token).status_code in (404, 422)


@pytest.mark.parametrize("role", ["owner", "admin"])
def test_nobody_can_be_invited_as_an_owner(
    server: Server, create_users: CreateUsers, role: str
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    response = server.client(ada).post(
        f"/api/trips/{trip_id}/invites", json={"role": role, "lifetime_seconds": DAY_SECONDS}
    )

    assert response.status_code == 422


@pytest.mark.parametrize("lifetime_seconds", [0, -1, 31 * DAY_SECONDS])
def test_every_link_expires_within_a_month(
    server: Server, create_users: CreateUsers, lifetime_seconds: int
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    response = server.client(ada).post(
        f"/api/trips/{trip_id}/invites",
        json={"role": "editor", "lifetime_seconds": lifetime_seconds},
    )

    assert response.status_code == 422


def test_opening_a_link_never_changes_the_role_of_a_member(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    as_viewer = create_invite(server, ada, trip_id, "viewer")["token"]
    as_editor = create_invite(server, ada, trip_id, "editor")["token"]

    for user, token in ((ada, as_viewer), (grace, as_viewer), (grace, as_editor)):
        assert accept(server, user, token).status_code == 200

    assert roles(server, ada, trip_id) == {ada.id: "owner", grace.id: "viewer"}


@pytest.mark.parametrize(("role", "status"), [("editor", 403), ("viewer", 403), (None, 404)])
def test_only_the_owner_can_manage_access(
    server: Server, create_users: CreateUsers, role: str | None, status: int
) -> None:
    [ada, grace, eve] = create_users(3)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)
    if role:
        add_by_invite(server, ada, trip_id, eve, role)
    invite = create_invite(server, ada, trip_id)
    before = roles(server, ada, trip_id)
    trip = f"/api/trips/{trip_id}"
    client = server.client(eve)

    answers = [
        client.get(f"{trip}/members"),
        client.patch(f"{trip}/members/{grace.id}", json={"role": "viewer"}),
        client.patch(f"{trip}/members/{eve.id}", json={"role": "editor"}),
        client.delete(f"{trip}/members/{grace.id}"),
        client.get(f"{trip}/invites"),
        client.post(f"{trip}/invites", json={"role": "editor", "lifetime_seconds": DAY_SECONDS}),
        client.delete(f"{trip}/invites/{invite['id']}"),
    ]

    assert [answer.status_code for answer in answers] == [status] * len(answers)
    assert roles(server, ada, trip_id) == before
    assert accept(server, grace, invite["token"]).status_code == 200


def test_nobody_learns_whether_a_trip_exists(server: Server, create_users: CreateUsers) -> None:
    [ada, eve] = create_users(2)
    client = server.client(eve)

    real = client.get(f"/api/trips/{create_trip(server, ada)}/members")
    made_up = client.get(f"/api/trips/{uuid4().hex}/members")

    assert (real.status_code, real.json()) == (made_up.status_code, made_up.json())


def test_an_owner_manages_only_their_own_trip(server: Server, create_users: CreateUsers) -> None:
    [ada, grace, eve] = create_users(3)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)
    invite = create_invite(server, ada, trip_id)
    eves_trip = f"/api/trips/{create_trip(server, eve)}"
    client = server.client(eve)

    client.delete(f"{eves_trip}/invites/{invite['id']}")
    response = client.delete(f"{eves_trip}/members/{grace.id}")

    assert response.status_code == 404
    assert accept(server, grace, invite["token"]).status_code == 200
    assert roles(server, ada, trip_id)[grace.id] == "editor"


def test_a_trip_always_has_exactly_one_owner(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)
    client = server.client(ada)
    members = f"/api/trips/{trip_id}/members"

    assert client.patch(f"{members}/{ada.id}", json={"role": "editor"}).status_code == 409
    assert client.delete(f"{members}/{ada.id}").status_code == 409
    assert client.patch(f"{members}/{grace.id}", json={"role": "owner"}).status_code == 422
    assert roles(server, ada, trip_id) == {ada.id: "owner", grace.id: "editor"}


def test_a_new_role_applies_to_open_connections(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)

    with join_trip(server, grace, trip_id) as phone, join_trip(server, grace, trip_id) as laptop:
        change_role(server, ada, trip_id, grace, "viewer")

        for connection in (phone, laptop):
            assert connection.receive() == {"type": "role", "role": "viewer"}
        refused = phone.add_day()
        phone.send_operations(refused)
        answer = phone.receive()
        assert (answer["code"], answer["op_ids"]) == ("rejected", [asdict(refused.id)])

        change_role(server, ada, trip_id, grace, "editor")

        assert laptop.receive() == {"type": "role", "role": "editor"}
        day = laptop.add_day()
        laptop.send_operations(day)
        assert laptop.receive() == ack_of(day)


def test_removing_someone_ends_their_open_connections(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)

    with (
        join_trip(server, ada, trip_id) as staying,
        join_trip(server, grace, trip_id) as phone,
        join_trip(server, grace, trip_id) as laptop,
    ):
        remove(server, ada, trip_id, grace)
        day = staying.add_day()
        staying.send_operations(day)

        assert staying.receive() == ack_of(day)
        for connection in (phone, laptop):
            assert connection.receive()["code"] == "no_access"
            assert connection.is_closed_by_server()
    assert server.client(grace).get("/api/trips").json() == []


def test_operations_of_a_former_member_are_rejected_when_they_arrive(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)

    with join_trip(server, ada, trip_id) as watcher, join_trip(server, grace, trip_id) as former:
        # Without telling this server, as if another server had just removed them.
        with psycopg.connect(postgres_url) as postgres:
            _delete_member(postgres, trip_id, grace)
        refused = former.add_day()
        former.send_operations(refused)

        answer = former.receive()
        assert (answer["code"], answer["op_ids"]) == ("rejected", [asdict(refused.id)])
        day = watcher.add_day()
        watcher.send_operations(day)
        assert watcher.receive() == ack_of(day)


def test_a_removal_that_open_connections_missed_can_be_repeated(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    """Postgres can store a removal and fail before it says so."""
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)

    with join_trip(server, grace, trip_id) as former:
        with psycopg.connect(postgres_url) as postgres:
            _delete_member(postgres, trip_id, grace)

        response = server.client(ada).delete(f"/api/trips/{trip_id}/members/{grace.id}")

        assert response.status_code == 404
        assert former.receive()["code"] == "no_access"
        assert former.is_closed_by_server()


def test_nobody_joins_the_board_while_they_are_being_removed(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)

    with (
        open_socket(server, grace.session) as socket,
        psycopg.connect(postgres_url) as postgres,
        ThreadPoolExecutor() as pool,
    ):
        _delete_member(postgres, trip_id, grace)
        answer = pool.submit(Connection(socket, Replica(uuid4().hex, grace.id)).join, trip_id)
        _wait_until_blocked_by(postgres)
        postgres.commit()

        assert answer.result()["code"] == "no_access"


def test_nobody_joins_with_a_link_while_it_is_being_revoked(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    token = create_invite(server, ada, trip_id)["token"]

    with psycopg.connect(postgres_url) as postgres, ThreadPoolExecutor() as pool:
        postgres.execute("DELETE FROM invites WHERE trip_id = %s", [trip_id])
        answer = pool.submit(accept, server, grace, token)
        _wait_until_blocked_by(postgres)
        postgres.commit()

        assert answer.result().status_code == 404
    assert roles(server, ada, trip_id) == {ada.id: "owner"}


def _delete_member(postgres: psycopg.Connection, trip_id: str, user: SignedInUser) -> None:
    postgres.execute("DELETE FROM members WHERE trip_id = %s AND user_id = %s", [trip_id, user.id])


def _wait_until_blocked_by(postgres: psycopg.Connection) -> None:
    """Wait until the server waits for what this connection has changed."""
    query = """
        SELECT FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
        """
    deadline = time.monotonic() + ANSWER_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        # Otherwise the transaction keeps seeing the same activity.
        postgres.execute("SELECT pg_stat_clear_snapshot()")
        if postgres.execute(query).fetchone() is not None:
            return
        time.sleep(0.01)
    pytest.fail("the server did not wait")


def test_a_change_of_access_leaves_other_connections_alone(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, grace, joan] = create_users(3)
    trip_id, other_trip_id = create_trip(server, ada), create_trip(server, ada)
    for user in (grace, joan):
        add_by_invite(server, ada, trip_id, user)
    add_by_invite(server, ada, other_trip_id, grace)

    with (
        join_trip(server, ada, trip_id) as owner,
        join_trip(server, joan, trip_id) as other_member,
        join_trip(server, ada, other_trip_id) as owner_elsewhere,
        join_trip(server, grace, other_trip_id) as elsewhere,
    ):
        remove(server, ada, trip_id, grace)

        for author, reader in ((owner, other_member), (owner_elsewhere, elsewhere)):
            day = author.add_day()
            author.send_operations(day)
            assert reader.receive() == relay_of(day)


def test_a_removed_member_cannot_return_with_an_old_link(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    token = create_invite(server, ada, trip_id)["token"]
    accept(server, grace, token)

    remove(server, ada, trip_id, grace)

    assert accept(server, grace, token).status_code == 404
    assert server.client(ada).get(f"/api/trips/{trip_id}/invites").json() == []
    add_by_invite(server, ada, trip_id, grace, "viewer")
    assert roles(server, ada, trip_id)[grace.id] == "viewer"


def test_someone_who_is_not_a_member_cannot_be_changed_or_removed(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, eve] = create_users(2)
    member = f"/api/trips/{create_trip(server, ada)}/members/{eve.id}"
    client = server.client(ada)

    assert client.patch(member, json={"role": "viewer"}).status_code == 404
    assert client.delete(member).status_code == 404


@pytest.mark.parametrize("role", ["owner", "editor", "viewer"])
def test_every_member_sees_names_but_no_emails(
    server: Server, create_users: CreateUsers, role: str
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    if role != "owner":
        add_by_invite(server, ada, trip_id, grace, role)
    members = [ada] if role == "owner" else [ada, grace]

    response = server.client(members[-1]).get(f"/api/trips/{trip_id}/member-names")

    assert response.status_code == 200
    assert {member["id"]: member for member in response.json()} == {
        member.id: {"id": member.id, "name": member.email.split("@")[0]} for member in members
    }


def test_only_members_see_names(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)
    names = f"/api/trips/{trip_id}/member-names"
    assert server.client(grace).get(names).status_code == 200

    remove(server, ada, trip_id, grace)

    former = server.client(grace).get(names)
    made_up = server.client(grace).get(f"/api/trips/{uuid4().hex}/member-names")
    assert former.status_code == 404
    assert (former.status_code, former.json()) == (made_up.status_code, made_up.json())
    assert server.client(None).get(names).status_code == 401


def test_the_owner_sees_who_the_members_are(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace, "viewer")

    assert server.client(ada).get(f"/api/trips/{trip_id}/members").json() == [
        {"id": ada.id, "email": ada.email, "role": "owner"},
        {"id": grace.id, "email": grace.email, "role": "viewer"},
    ]


def delete_trip(server: Server, user: SignedInUser, trip_id: str) -> httpx.Response:
    return server.client(user).delete(f"/api/trips/{trip_id}")


def test_a_deleted_trip_is_gone_for_everyone(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada, grace, joan] = create_users(3)
    trip_id, kept_id = create_trip(server, ada), create_trip(server, ada)
    token = create_invite(server, ada, trip_id)["token"]
    accept(server, grace, token)

    with (
        join_trip(server, ada, trip_id) as owner,
        join_trip(server, grace, trip_id) as editor,
        join_trip(server, ada, kept_id) as elsewhere,
    ):
        day = editor.add_day()
        editor.send_operations(day)
        assert editor.receive() == ack_of(day)
        assert owner.receive() == relay_of(day)

        assert delete_trip(server, ada, trip_id).status_code == 204

        for connection in (owner, editor):
            assert connection.receive()["code"] == "no_access"
            assert connection.is_closed_by_server()
        kept_day = elsewhere.add_day()
        elsewhere.send_operations(kept_day)
        assert elsewhere.receive() == ack_of(kept_day)

    for user in (ada, grace):
        with open_socket(server, user.session) as socket:
            answer = Connection(socket, Replica(uuid4().hex, user.id)).join(trip_id)
            assert answer["code"] == "no_access"
        assert trip_id not in [trip["id"] for trip in server.client(user).get("/api/trips").json()]
    assert accept(server, joan, token).status_code == 404
    assert delete_trip(server, ada, trip_id).status_code == 404
    with psycopg.connect(postgres_url) as postgres:
        stored = postgres.execute(
            "SELECT FROM operations WHERE trip_id = %s AND replica_id = %s",
            [trip_id, day.id.replica_id],
        )
        assert stored.fetchone() is not None


def test_only_the_owner_can_delete_a_trip(server: Server, create_users: CreateUsers) -> None:
    [ada, grace, vera, eve] = create_users(4)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace)
    add_by_invite(server, ada, trip_id, vera, "viewer")

    assert delete_trip(server, grace, trip_id).status_code == 403
    assert delete_trip(server, vera, trip_id).status_code == 403
    assert delete_trip(server, eve, trip_id).status_code == 404
    assert server.client().delete(f"/api/trips/{trip_id}").status_code == 401
    assert len(roles(server, ada, trip_id)) == 3


def test_nobody_is_left_on_a_trip_when_they_join_while_it_is_deleted(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    create_invite(server, ada, trip_id)

    with psycopg.connect(postgres_url) as postgres, ThreadPoolExecutor() as pool:
        # As a server that has let someone in and not committed that yet.
        postgres.execute("SELECT FROM invites WHERE trip_id = %s FOR SHARE", [trip_id])
        postgres.execute(
            "INSERT INTO members (trip_id, user_id, role) VALUES (%s, %s, 'editor')",
            [trip_id, grace.id],
        )
        answer = pool.submit(delete_trip, server, ada, trip_id)
        _wait_until_blocked_by(postgres)
        postgres.commit()

        assert answer.result().status_code == 204
    assert server.client(grace).get("/api/trips").json() == []


def test_a_trip_can_be_deleted_twice_at_once(
    server: Server, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with psycopg.connect(postgres_url) as postgres, ThreadPoolExecutor() as pool:
        postgres.execute("SELECT FROM members WHERE trip_id = %s FOR UPDATE", [trip_id])
        answers = [pool.submit(delete_trip, server, ada, trip_id) for _ in range(2)]
        _wait_until_blocked_by(postgres)
        postgres.commit()

        assert sorted(answer.result().status_code for answer in answers) == [204, 404]
