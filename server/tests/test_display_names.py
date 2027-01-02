"""The name that a user chose for others to see (ADR 0037)."""

import json
from typing import Any

import httpx
import pytest

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer, sign_in
from .sync_client import create_trip

NAME_CHANGES_PER_HOUR = 30
UNREACHABLE_REDIS = "redis://127.0.0.1:1"


def choose(
    server: Server, user: SignedInUser, name: object, whose: SignedInUser | None = None
) -> httpx.Response:
    return server.client(user).put(
        f"/api/users/{(whose or user).id}/display-name",
        # Not json=, which cannot send every text that a faulty client can.
        content=json.dumps({"display_name": name}),
        headers={"Content-Type": "application/json"},
    )


def me(server: Server, user: SignedInUser) -> Any:
    return server.client(user).get("/api/me").json()


def names_on(server: Server, trip_id: str, reader: SignedInUser) -> list[str]:
    listed = server.client(reader).get(f"/api/trips/{trip_id}/member-names").json()
    assert all(each.keys() == {"id", "name"} for each in listed)
    return [each["name"] for each in listed]


def test_a_name_is_the_same_on_every_trip_until_it_is_removed(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trips = [create_trip(server, ada), create_trip(server, ada)]
    for trip_id in trips:
        add_member(trip_id, grace, "viewer")
    unchosen = {"id": ada.id, "email": ada.email}
    assert me(server, ada) == unchosen

    chosen = choose(server, ada, "Ada Lovelace")

    assert (chosen.status_code, chosen.json()) == (
        200,
        {**unchosen, "display_name": "Ada Lovelace"},
    )
    assert me(server, ada) == chosen.json()
    for trip_id in trips:
        assert names_on(server, trip_id, grace) == ["Ada Lovelace", grace.email.split("@")[0]]

    removed = choose(server, ada, None)

    assert (removed.status_code, removed.json()) == (200, unchosen)
    for trip_id in trips:
        assert names_on(server, trip_id, grace) == [
            each.email.split("@")[0] for each in (ada, grace)
        ]


def test_the_owner_can_tell_members_with_the_same_name_apart(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace, joan] = create_users(3)
    trip_id = create_trip(server, ada)
    for user in (grace, joan):
        add_member(trip_id, user)
        assert choose(server, user, "Sam").status_code == 200

    members = server.client(ada).get(f"/api/trips/{trip_id}/members").json()

    assert members[0] == {"id": ada.id, "email": ada.email, "role": "owner"}
    assert {each["email"]: each["display_name"] for each in members[1:]} == {
        grace.email: "Sam",
        joan.email: "Sam",
    }
    assert server.client(grace).get(f"/api/trips/{trip_id}/members").status_code == 403


def test_names_are_listed_by_name_after_the_owner(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, *others] = create_users(4)
    trip_id = create_trip(server, ada)
    for user, name in zip([ada, *others], ["Zoe", "chris", "Ben", "Dana"], strict=True):
        if user != ada:
            add_member(trip_id, user)
        choose(server, user, name)

    assert names_on(server, trip_id, others[0]) == ["Zoe", "Ben", "chris", "Dana"]


def test_signing_in_again_says_which_name_it_is(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    choose(server, ada, "Ada")

    again = sign_in(server, ada.email)

    assert again.get("/api/me").json() == {"id": ada.id, "email": ada.email, "display_name": "Ada"}


@pytest.mark.parametrize(
    "name",
    [
        "A",
        "x" * 40,
        # Each is one character, although JavaScript counts two.
        "𞤀" * 40,
        "Zoë O'Brien-Łuczak, Jr.",
        "김철수",
        "山田 太郎",
        "محمد علي",
        "שרה",
        "प्रिया",
        # Persian needs the character that keeps two letters apart, and some emoji one that joins.
        "علی\u200cرضا",  # noqa: RUF001
        "👩\u200d🚀",
        "42",
    ],
)
def test_names_in_any_script_work(server: Server, create_users: CreateUsers, name: str) -> None:
    [ada] = create_users(1)

    assert choose(server, ada, name).status_code == 200
    assert me(server, ada)["display_name"] == name


REFUSED = {
    "empty": "",
    "only a space": " ",
    "space before": " Ada",
    "space after": "Ada ",
    "wide space after": "Ada\u3000",
    "too long": "x" * 41,
    "line feed": "Ada\nLovelace",
    "line feed after": "Ada\n",
    "carriage return": "Ada\rLovelace",
    "line separator": "Ada\u2028Lovelace",
    "paragraph separator": "Ada\u2029Lovelace",
    "next line": "Ada\u0085Lovelace",
    "nul": "Ada\0",
    "tab": "Ada\tLovelace",
    "escape": "Ada\x1b[31m",
    "delete": "Ada\x7f",
    "right to left override": "Ada\u202eecalevoL",
    "embedding": "Ada\u202aLovelace",
    "isolate": "Ada\u2067Lovelace",
    "right to left mark": "Ada\u200fLovelace",
    "Arabic letter mark": "Ada\u061cLovelace",
    "nothing to see": "\u200b\u200d",
    "a letter that is blank": "\u3164",
    "half a character": "Ada\ud800",
    "a number": 42,
    "a list": ["Ada"],
}


@pytest.mark.parametrize("name", REFUSED.values(), ids=REFUSED.keys())
def test_what_is_not_a_name_is_refused(
    server: Server, create_users: CreateUsers, name: object
) -> None:
    [ada] = create_users(1)
    choose(server, ada, "Ada")

    refused = choose(server, ada, name)

    assert refused.status_code == 422
    assert all(each.keys() == {"loc", "msg"} for each in refused.json()["detail"])
    assert "Lovelace" not in refused.text
    assert me(server, ada)["display_name"] == "Ada"


def test_a_request_without_a_name_does_not_remove_it(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    choose(server, ada, "Ada")

    path = f"/api/users/{ada.id}/display-name"

    assert server.client(ada).put(path, json={}).status_code == 422
    assert me(server, ada)["display_name"] == "Ada"


def test_nobody_names_someone_else(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)

    # As from a tab that did not notice that someone else signed in.
    assert choose(server, grace, "Ada", whose=ada).status_code == 401
    path = f"/api/users/{ada.id}/display-name"
    assert server.client(None).put(path, json={"display_name": "Ada"}).status_code == 401
    for user in (ada, grace):
        assert me(server, user) == {"id": user.id, "email": user.email}


@pytest.mark.parametrize("has_redis", [True, False])
def test_changing_it_is_limited_for_each_user(
    start_server: StartServer, create_users: CreateUsers, has_redis: bool
) -> None:
    [ada, grace] = create_users(2)
    server = start_server(**({} if has_redis else {"WAYPOINT_REDIS_URL": UNREACHABLE_REDIS}))

    for count in range(2 * NAME_CHANGES_PER_HOUR):
        answer = choose(server, ada, f"Ada {count}")
        if answer.status_code != 200:
            break

    # Without Redis they get some back while they go on.
    assert count == NAME_CHANGES_PER_HOUR or (not has_redis and count == NAME_CHANGES_PER_HOUR + 1)
    assert answer.status_code == 429
    assert answer.json()["detail"].startswith("You have changed your name often. Try again in ")
    assert int(answer.headers["Retry-After"]) > 0
    assert me(server, ada)["display_name"] == f"Ada {count - 1}"
    assert choose(server, grace, "Grace").status_code == 200


def test_the_log_names_nobody(start_server: StartServer, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    server = start_server(WAYPOINT_REDIS_URL=UNREACHABLE_REDIS)
    trip_id = create_trip(server, ada)

    choose(server, ada, "Secretname")
    choose(server, ada, "Secretname\n")
    names_on(server, trip_id, ada)
    server.client(ada).get(f"/api/trips/{trip_id}/members")

    log = server.wait_for_log(r"(?s).*display-name.*422.*members.*")
    assert "Secretname" not in log
