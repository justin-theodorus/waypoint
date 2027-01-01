"""Reading the history of a trip page by page."""

from typing import Any
from uuid import uuid4

import httpx
import pytest
from waypoint_core import OperationId, Replica, operation_to_json

from .conftest import AddMember, CreateUsers, Server, SignedInUser
from .sync_client import Connection, ack_of, create_trip, join_trip, now_ms

PAGE_SIZE = 50


def read_history(
    server: Server, user: SignedInUser | None, trip_id: str, **params: str
) -> httpx.Response:
    return server.client(user).get(f"/api/trips/{trip_id}/history", params=params)


def as_param(operation_id: OperationId) -> str:
    return f"{operation_id.replica_id}:{operation_id.seq}"


def rename(connection: Connection, name: str, at: int | None = None) -> OperationId:
    """Rename the trip, and wait until that is stored."""
    operation = connection.replica.set_trip_field("name", name, now_ms=at or now_ms())
    connection.send_operations(operation)
    assert connection.receive() == ack_of(operation)
    return operation.id


def names_in(history: dict[str, Any]) -> list[str]:
    changes = [operation["change"] for operation in history["operations"]]
    return [change["value"] for change in changes if change.get("field") == "name"]


def test_history_is_the_newest_operations_first(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        created = connection.replica.missing_from({})
        rename(connection, "Portugal")
        rename(connection, "Spain")

        history = read_history(server, ada, trip_id).json()

    assert names_in(history) == ["Spain", "Portugal", "Lisbon with friends"]
    # The last ones are those that made the trip.
    assert history["operations"][2:] == [operation_to_json(each) for each in reversed(created)]
    assert history["has_older"] is False


def test_older_operations_come_page_by_page(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        # All in the same millisecond, so that only the counter tells them apart.
        at = now_ms()
        operations = [
            connection.replica.set_trip_field("name", f"Name {number}", now_ms=at)
            for number in range(PAGE_SIZE * 2)
        ]
        connection.send_operations(*operations)
        assert connection.receive() == ack_of(*operations)
        everything = connection.replica.missing_from({})

    pages = [read_history(server, ada, trip_id).json()]
    while pages[-1]["has_older"]:
        oldest = OperationId(**pages[-1]["operations"][-1]["id"])
        pages.append(read_history(server, ada, trip_id, before=as_param(oldest)).json())

    assert [len(page["operations"]) for page in pages] == [
        PAGE_SIZE,
        PAGE_SIZE,
        len(everything) - 2 * PAGE_SIZE,
    ]
    read = [operation for page in pages for operation in page["operations"]]
    assert read == [operation_to_json(each) for each in reversed(everything)]


def test_a_change_that_arrives_late_is_where_it_was_made(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    with (
        join_trip(server, ada, trip_id) as online,
        join_trip(server, grace, trip_id) as offline,
    ):
        late = offline.replica.set_trip_field("name", "Late", now_ms=now_ms())
        rename(online, "First to arrive", at=late.timestamp.wall_ms + 1)
        assert offline.receive()["type"] == "ops"
        offline.send_operations(late)
        assert offline.receive() == ack_of(late)

        history = read_history(server, grace, trip_id).json()

    assert names_in(history) == ["First to arrive", "Late", "Lisbon with friends"]


def test_a_clock_tie_is_in_the_order_that_decides_it(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    at = now_ms() + 1_000
    # The core compares replica IDs as text, so letters come after digits.
    for first_letter in ("b", "1", "f"):
        replica = Replica(first_letter + uuid4().hex[1:], ada.id)
        operation = replica.set_trip_field("name", first_letter, now_ms=at)
        with join_trip(server, ada, trip_id) as connection:
            connection.send_operations(operation)
            assert connection.receive() == ack_of(operation)

    with join_trip(server, ada, trip_id) as connection:
        assert connection.replica.trip().name == "f"
    history = read_history(server, ada, trip_id).json()
    assert names_in(history)[:3] == ["f", "b", "1"]


def test_everything_back_to_an_operation_can_be_read_again(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        oldest = rename(connection, "Oldest")
        operations = [
            connection.replica.set_trip_field("name", f"Name {number}", now_ms=now_ms())
            for number in range(PAGE_SIZE)
        ]
        connection.send_operations(*operations)
        assert connection.receive() == ack_of(*operations)

        history = read_history(server, ada, trip_id, back_to=as_param(oldest)).json()

    expected = [f"Name {number}" for number in reversed(range(PAGE_SIZE))]
    assert names_in(history) == [*expected, "Oldest"]
    assert history["has_older"] is True


def test_every_member_can_read_history(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, editor, viewer] = create_users(3)
    trip_id = create_trip(server, ada)
    add_member(trip_id, editor, "editor")
    add_member(trip_id, viewer, "viewer")

    answers = [read_history(server, user, trip_id) for user in (ada, editor, viewer)]

    assert [answer.status_code for answer in answers] == [200, 200, 200]
    assert answers[0].json() == answers[1].json() == answers[2].json()
    # An author is an ID. Who that is, and by which name, is not for history to say.
    assert ada.email not in answers[2].text
    assert {each["author"] for each in answers[2].json()["operations"]} == {ada.id}


def test_only_members_can_read_history(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    removed = server.client(ada).delete(f"/api/trips/{trip_id}/members/{grace.id}")
    assert removed.status_code == 204

    former = read_history(server, grace, trip_id)
    made_up = read_history(server, grace, uuid4().hex)

    assert former.status_code == 404
    assert (former.status_code, former.json()) == (made_up.status_code, made_up.json())
    assert read_history(server, None, trip_id).status_code == 401


def test_a_place_in_another_trip_says_nothing_about_it(
    server: Server, create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    own_trip, other_trip = create_trip(server, grace), create_trip(server, ada)
    with join_trip(server, ada, other_trip) as connection:
        elsewhere = rename(connection, "Secret")

    for name in ("before", "back_to"):
        history = read_history(server, grace, own_trip, **{name: as_param(elsewhere)})

        assert history.status_code == 200
        assert history.json() == {"operations": [], "has_older": False}


@pytest.mark.parametrize("name", ["before", "back_to"])
@pytest.mark.parametrize(
    "value",
    ["", "a:1", f"{'a' * 32}:0", f"{'a' * 32}:-1", "a" * 32, f"{'a' * 32}:9007199254740992", "\0"],
)
def test_a_malformed_place_is_refused(
    server: Server, create_users: CreateUsers, name: str, value: str
) -> None:
    [ada] = create_users(1)

    answer = read_history(server, ada, create_trip(server, ada), **{name: value})

    assert answer.status_code == 422
