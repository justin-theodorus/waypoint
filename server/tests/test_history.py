"""Reading the history of a trip page by page."""

import asyncio
import json
from itertools import batched
from typing import Any
from uuid import uuid4

import httpx
import psycopg
import pytest
from waypoint_core import Operation, OperationId, Replica, operation_to_json
from waypoint_server.history import read_missing as read_missing_operations
from waypoint_server.history import read_newest_page, read_page_back_to, read_page_before

from .conftest import AddMember, CreateUsers, Server, SignedInUser
from .sync_client import Connection, ack_of, create_trip, join_trip, now_ms

PAGE_SIZE = 50
# Of a request that is not for a page.
MOST_AT_ONCE = 100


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


def rename_often(connection: Connection, count: int) -> list[Operation]:
    """Rename the trip this often, and wait until that is stored."""
    operations = [
        connection.replica.set_trip_field("name", f"Name {number}", now_ms=now_ms())
        for number in range(count)
    ]
    for batch in batched(operations, 100, strict=False):
        connection.send_operations(*batch)
        while (answer := connection.receive())["type"] == "ops":
            pass
        assert answer == ack_of(*batch)
    return operations


def test_an_earlier_board_gets_only_the_newest_of_a_long_history_and_can_go_on(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        rename(connection, "Older")
        oldest = rename(connection, "Oldest that it has")
        rename_often(connection, MOST_AT_ONCE * 2)

        history = read_history(server, ada, trip_id, back_to=as_param(oldest)).json()
        before = read_history(server, ada, trip_id, before=as_param(oldest)).json()

    expected = [f"Name {number}" for number in reversed(range(MOST_AT_ONCE, MOST_AT_ONCE * 2))]
    # It asks for what is older than the last one.
    assert names_in(history) == [*expected, "Oldest that it has"]
    assert history["has_older"] is True
    assert names_in(before)[0] == "Older"


def read_missing(
    server: Server, user: SignedInUser | None, trip_id: str, version_vector: object
) -> httpx.Response:
    return server.client(user).post(
        f"/api/trips/{trip_id}/history/missing", json={"version_vector": version_vector}
    )


def test_what_came_later_can_be_read_wherever_it_is(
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
        rename(online, "Known", at=late.timestamp.wall_ms + 1)
        known = read_history(server, ada, trip_id).json()["version_vector"]
        nothing = read_missing(server, ada, trip_id, known).json()

        new = rename(online, "New", at=late.timestamp.wall_ms + 2)
        offline.send_operations(late)
        while offline.receive() != ack_of(late):
            pass
        missing = read_missing(server, ada, trip_id, known).json()

    assert nothing == {"operations": [], "left_count": 0}
    assert missing["left_count"] == 0
    found = [OperationId(**each["id"]) for each in missing["operations"]]
    assert sorted(found, key=as_param) == sorted([new, late.id], key=as_param)


def test_much_that_came_later_is_sent_in_parts(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)
    known = read_history(server, ada, trip_id).json()["version_vector"]
    with (
        join_trip(server, ada, trip_id) as first,
        join_trip(server, grace, trip_id) as second,
    ):
        made = [*rename_often(first, MOST_AT_ONCE + 30), *rename_often(second, MOST_AT_ONCE)]

    found: list[str] = []
    left_counts: list[int] = []
    while not left_counts or left_counts[-1]:
        missing = read_missing(server, ada, trip_id, known).json()
        left_counts.append(missing["left_count"])
        for operation_id in (OperationId(**each["id"]) for each in missing["operations"]):
            found.append(as_param(operation_id))
            replica_id, seq = operation_id.replica_id, operation_id.seq
            known[replica_id] = max(known.get(replica_id, 0), seq)

    assert left_counts == [MOST_AT_ONCE + 30, 30, 0]
    assert sorted(found) == sorted(as_param(each.id) for each in made)


# Many short trips, as Postgres knows, and a long one that it does not know of yet.
ADD_TRIPS = """
WITH
  made AS (
    SELECT md5('trip' || trip) AS trip_id, md5('replica' || trip) AS replica_id
    FROM generate_series(%(first)s::int, %(last)s::int) AS trip
  ),
  author AS (
    INSERT INTO users (id, email) VALUES (md5(%(first)s::text), %(first)s::text) RETURNING id
  ),
  trip AS (INSERT INTO trips (id) SELECT trip_id FROM made RETURNING id),
  replica AS (
    INSERT INTO replicas (trip_id, replica_id, user_id, last_seq)
    SELECT trip_id, replica_id, author.id, %(operations)s FROM made, author
  )
INSERT INTO operations (trip_id, replica_id, seq, operation)
SELECT trip_id, replica_id, seq, jsonb_build_object(
  'id', jsonb_build_object('replica_id', replica_id, 'seq', seq),
  'timestamp', jsonb_build_object('wall_ms', 1800000000000 + seq, 'counter', 0)
)
FROM made, generate_series(1, %(operations)s::int) AS seq
"""


# With few operations Postgres would rather read all of the trip for the missing ones, and with
# more of them for a page.
@pytest.mark.parametrize(("short_trips", "operations_each"), [(20, 6), (300, 40)])
@pytest.mark.usefixtures("migrated")
def test_a_page_is_read_without_the_rest_of_a_long_trip(
    postgres_url: str, short_trips: int, operations_each: int
) -> None:
    plans: list[dict[str, Any]] = []

    async def read_in_every_way(database: psycopg.AsyncConnection) -> None:
        trips = {"first": 1, "last": short_trips, "operations": operations_each}
        await database.execute(ADD_TRIPS, trips)
        await database.execute("ANALYZE operations")
        number = short_trips + 1
        await database.execute(ADD_TRIPS, {"first": number, "last": number, "operations": 1_000})
        cursor = await database.execute(
            "SELECT md5('trip' || %(number)s::int), md5('replica' || %(number)s::int)",
            {"number": number},
        )
        row = await cursor.fetchone()
        assert row is not None
        trip_id, replica_id = row

        # Has Postgres say how it ran each query, and how many rows that took.
        for setting in (
            "LOAD 'auto_explain'",
            "SET auto_explain.log_min_duration = 0",
            "SET auto_explain.log_analyze = on",
            "SET auto_explain.log_format = json",
            "SET client_min_messages = log",
        ):
            await database.execute(setting)
        database.add_notice_handler(
            lambda notice: plans.append(
                json.loads((notice.message_primary or "").partition("plan:")[2])
            )
        )
        # First, because the others tell Postgres not to sort.
        missing = await read_missing_operations(
            database, trip_id, stored={replica_id: 1_000}, held={replica_id: 100}
        )
        newest = await read_newest_page(database, trip_id)
        before = await read_page_before(database, trip_id, OperationId(replica_id, 500))
        back_to = await read_page_back_to(database, trip_id, OperationId(replica_id, 1))
        found = [missing, newest.operations, before.operations, back_to.operations]
        assert list(map(len, found)) == [MOST_AT_ONCE, PAGE_SIZE, PAGE_SIZE, MOST_AT_ONCE + 1]

    async def scenario() -> None:
        async with (
            await psycopg.AsyncConnection.connect(postgres_url) as database,
            database.transaction(force_rollback=True),
        ):
            await read_in_every_way(database)

    def most_rows(node: dict[str, Any]) -> float:
        return max([node["Actual Rows"], *map(most_rows, node.get("Plans", []))])

    asyncio.run(scenario())
    assert len(plans) >= 4
    for plan in plans:
        assert most_rows(plan["Plan"]) <= MOST_AT_ONCE, plan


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

    assert read_missing(server, grace, trip_id, {}).status_code == 404
    assert read_missing(server, None, trip_id, {}).status_code == 401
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


def test_a_very_long_version_vector_is_refused(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    too_long = {uuid4().hex: 1 for _ in range(10_000)}

    answer = read_missing(server, ada, trip_id, too_long)

    assert answer.status_code == 413


@pytest.mark.parametrize(
    "version_vector", [None, [], {"a": 1}, {"a" * 32: 0}, {"a" * 32: 10**15}, {"a" * 32: "x"}]
)
def test_a_malformed_version_vector_is_refused(
    server: Server, create_users: CreateUsers, version_vector: object
) -> None:
    [ada] = create_users(1)

    answer = read_missing(server, ada, create_trip(server, ada), version_vector)

    assert answer.status_code == 422
