import time
from dataclasses import asdict
from typing import Any
from uuid import uuid4

import httpx
import psycopg
import pytest

from .conftest import CreateUsers, Server, SignedInUser
from .sync_client import ack_of, create_trip, join_trip, relay_of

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
    return server.client(user).post("/api/invites/accept", json={"token": token})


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

    for guest in (grace, joan):
        response = accept(server, guest, token)

        assert (response.status_code, response.json()) == (200, {"trip_id": trip_id})
        with join_trip(server, guest, trip_id) as connection:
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


@pytest.mark.parametrize("token", ["", "made-up", "\0", "x" * 10_000])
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
            postgres.execute(
                "DELETE FROM members WHERE trip_id = %s AND user_id = %s", [trip_id, grace.id]
            )
        refused = former.add_day()
        former.send_operations(refused)

        answer = former.receive()
        assert (answer["code"], answer["op_ids"]) == ("rejected", [asdict(refused.id)])
        day = watcher.add_day()
        watcher.send_operations(day)
        assert watcher.receive() == ack_of(day)


def test_a_change_of_access_leaves_other_connections_alone(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, grace, joan] = create_users(3)
    trip_id, other_trip_id = create_trip(server, ada), create_trip(server, ada)
    for guest in (grace, joan):
        add_by_invite(server, ada, trip_id, guest)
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


def test_the_owner_sees_who_the_members_are(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_by_invite(server, ada, trip_id, grace, "viewer")

    assert server.client(ada).get(f"/api/trips/{trip_id}/members").json() == [
        {"id": ada.id, "email": ada.email, "role": "owner"},
        {"id": grace.id, "email": grace.email, "role": "viewer"},
    ]
