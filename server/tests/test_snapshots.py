import json
import random
import subprocess
import time
from collections.abc import Callable, Iterator
from contextlib import suppress
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from waypoint_core import (
    EqualSplit,
    Operation,
    OperationId,
    Replica,
    Revision,
    StopField,
    operation_from_json,
    operation_to_json,
)

from .conftest import CreateUsers, Server, SignedInUser
from .sync_client import (
    Connection,
    ack_of,
    create_trip,
    join_trip,
    now_ms,
    open_socket,
    relay_of,
)

OPERATIONS_PER_SNAPSHOT = 500
OPERATIONS_PER_MESSAGE = 100
BUILD_TIMEOUT_SECONDS = 10
FIELDS: tuple[StopField, ...] = ("name", "notes")


@pytest.fixture
def postgres(postgres_url: str, migrated: None) -> Iterator[psycopg.Connection]:
    with psycopg.connect(postgres_url, autocommit=True) as connection:
        yield connection


def edit_a_lot(connection: Connection, count: int = OPERATIONS_PER_SNAPSHOT) -> None:
    """Make this many random changes to days and stops, and wait until all are stored."""
    choose = random.Random(14)
    operations = [_make_random_change(connection.replica, choose) for _ in range(count)]
    for start in range(0, count, OPERATIONS_PER_MESSAGE):
        batch = operations[start : start + OPERATIONS_PER_MESSAGE]
        connection.send_operations(*batch)
        assert connection.receive() == ack_of(*batch)


def _make_random_change(replica: Replica, choose: random.Random) -> Operation:
    trip, at = replica.trip(), now_ms()
    day = choose.choice(trip.days)
    after = choose.choice([None, *day.stops])
    place: dict[str, OperationId | None] = {"day": day.id, "after": after.id if after else None}
    stops = [stop.id for each in trip.days for stop in each.stops]
    if len(stops) < 5:
        return replica.add_stop(**place, now_ms=at)
    stop = choose.choice([each for each in stops if each != place["after"]])
    changes: list[Callable[[], Operation]] = [
        lambda: replica.add_stop(**place, now_ms=at),
        lambda: replica.move_stop(stop, **place, now_ms=at),
        lambda: replica.move_day(day.id, after=None, now_ms=at),
        lambda: replica.set_vote(stop, choose.choice([True, False, None]), now_ms=at),
        lambda: replica.set_trip_field("name", f"Trip {choose.random()}", now_ms=at),
        lambda: replica.set_stop_field(
            stop, choose.choice(FIELDS), f"Caf\N{LATIN SMALL LETTER E WITH ACUTE} {at}", now_ms=at
        ),
        lambda: replica.delete_stop(stop, now_ms=at),
    ]
    return choose.choices(changes, weights=[3, 4, 1, 4, 2, 6, 2])[0]()


def make_any_change(replica: Replica, known: list[OperationId], choose: random.Random) -> Operation:
    """Make a random change of any kind, also to what others have deleted."""
    trip, at = replica.trip(), now_ms()
    travellers = [each.id for each in trip.travellers]
    paid_for = tuple(choose.sample(travellers, choose.randint(1, len(travellers))))
    revision = Revision(
        description=f"Dinner {choose.random()}",
        amount=choose.randint(1, 9_999),
        currency="EUR",
        payer=choose.choice(travellers),
        split=EqualSplit(paid_for),
    )
    changes: list[Callable[[], Operation]] = [
        lambda: replica.restore_day(choose.choice(known), now_ms=at),
        lambda: replica.restore_stop(choose.choice(known), now_ms=at),
        lambda: replica.restore_expense(choose.choice(known), now_ms=at),
        lambda: replica.add_day(after=None, now_ms=at),
        lambda: replica.delete_day(choose.choice(trip.days[1:]).id, now_ms=at),
        lambda: replica.add_stop(day=None, after=None, now_ms=at),
        lambda: replica.add_traveller("Ada", now_ms=at),
        lambda: replica.add_expense(revision, now_ms=at),
        lambda: replica.correct_expense(choose.choice(trip.expenses).id, revision, now_ms=at),
        lambda: replica.delete_expense(choose.choice(trip.expenses).id, now_ms=at),
        *[lambda: _make_random_change(replica, choose)] * 12,
    ]
    while True:
        # Not every change is possible at every moment.
        with suppress(ValueError, IndexError):
            return choose.choice(changes)()


def read_operations(postgres: psycopg.Connection, trip_id: str) -> list[dict[str, Any]]:
    rows = postgres.execute(
        "SELECT operation FROM operations WHERE trip_id = %s ORDER BY position", [trip_id]
    )
    return [operation for (operation,) in rows]


def wait_for_snapshot(
    postgres: psycopg.Connection, trip_id: str, covering: int = OPERATIONS_PER_SNAPSHOT
) -> dict[str, int]:
    """The version vector of a snapshot that covers at least this many operations."""
    deadline = time.monotonic() + BUILD_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        row = postgres.execute(
            "SELECT version_vector FROM snapshots WHERE trip_id = %s", [trip_id]
        ).fetchone()
        if row and sum(row[0].values()) >= covering:
            vector: dict[str, int] = row[0]
            return vector
        time.sleep(0.05)
    pytest.fail(f"no snapshot covers {covering} operations")


def is_covered(operation: dict[str, Any], vector: dict[str, int]) -> bool:
    return bool(operation["id"]["seq"] <= vector.get(operation["id"]["replica_id"], 0))


def replay(operations: list[dict[str, Any]]) -> Replica:
    replica = Replica(uuid4().hex, uuid4().hex)
    replica.receive(map(operation_from_json, operations))
    return replica


def test_a_new_replica_gets_a_snapshot_and_the_operations_after_it(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    before = read_operations(postgres, trip_id)
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author)
        covered = wait_for_snapshot(postgres, trip_id)
        later = author.add_day()
        author.send_operations(later)
        assert author.receive() == ack_of(later)

    with open_socket(server, ada.session) as socket:
        newcomer = Connection(socket, Replica(uuid4().hex, ada.id))
        answer = newcomer.join(trip_id)

        # Every operation is still in Postgres.
        history = read_operations(postgres, trip_id)
        assert history[: len(before)] == before
        assert len(history) == len(before) + OPERATIONS_PER_SNAPSHOT + 1
        assert answer["snapshot"]["version_vector"] == covered
        assert answer["ops"] == [each for each in history if not is_covered(each, covered)]
        assert operation_to_json(later) in answer["ops"]
        assert len(answer["snapshot"]["operations"]) < sum(covered.values())
        assert newcomer.replica.trip() == replay(history).trip() == author.replica.trip()
        assert newcomer.replica.version_vector() == answer["version_vector"]
        # It can go on from there.
        day = newcomer.add_day()
        newcomer.send_operations(day)
        assert newcomer.receive() == ack_of(day)


def test_a_replica_that_is_slightly_behind_gets_only_operations(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author, OPERATIONS_PER_SNAPSHOT - 100)
        with join_trip(server, ada, trip_id) as visitor:
            replica = visitor.replica
        edit_a_lot(author, 100)
        # The snapshot covers operations that the visitor lacks, and there is one after it.
        wait_for_snapshot(postgres, trip_id)
        author.send_operations(author.add_day())
        author.receive()

    known = replica.version_vector()
    with open_socket(server, ada.session) as socket:
        answer = Connection(socket, replica).join(trip_id)

    history = read_operations(postgres, trip_id)
    assert "snapshot" not in answer
    assert answer["ops"] == [each for each in history if not is_covered(each, known)]
    assert replica.trip() == replay(history).trip()


def test_a_replica_that_is_far_behind_keeps_what_it_has_not_sent(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as visitor:
        replica = visitor.replica
        offline = visitor.add_day()
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author)
        wait_for_snapshot(postgres, trip_id)

    with open_socket(server, ada.session) as socket:
        returning = Connection(socket, replica)
        assert "snapshot" in returning.join(trip_id)
        returning.send_operations(offline)
        assert returning.receive() == ack_of(offline)

        assert returning.replica.trip() == replay(read_operations(postgres, trip_id)).trip()


def test_a_snapshot_of_concurrent_changes_gives_the_same_trip_as_every_operation(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    choose = random.Random(41)
    with (
        join_trip(server, ada, trip_id) as first,
        join_trip(server, ada, trip_id) as second,
        join_trip(server, ada, trip_id) as third,
    ):
        editors = [first, second, third]
        traveller = first.replica.add_traveller("Grace", now_ms=now_ms())
        _send_to_all(first, [traveller], editors)
        known = [traveller.id]
        for _ in range(3):
            # All of them before any is sent, so that they are concurrent.
            made = [
                [
                    make_any_change(editor.replica, known, choose)
                    for _ in range(OPERATIONS_PER_MESSAGE)
                ]
                for editor in editors
            ]
            for editor, operations in zip(editors, made, strict=True):
                _send_to_all(editor, operations, editors)
                known += [each.id for each in operations]
        covered = wait_for_snapshot(postgres, trip_id)

        with open_socket(server, ada.session) as socket:
            newcomer = Connection(socket, Replica(uuid4().hex, ada.id))
            assert newcomer.join(trip_id)["snapshot"]["version_vector"] == covered

            replayed = replay(read_operations(postgres, trip_id))
            assert newcomer.replica.trip() == replayed.trip()
            assert newcomer.replica.version_vector() == replayed.version_vector()
            assert all(each.replica.trip() == replayed.trip() for each in editors)
            # Every kind of thing is on it, so the comparison means something.
            trip = replayed.trip()
            assert trip.days
            assert trip.ideas
            assert trip.expenses
            assert len(trip.travellers) > 1


def _send_to_all(
    sender: Connection, operations: list[Operation], everyone: list[Connection]
) -> None:
    sender.send_operations(*operations)
    for each in everyone:
        expected = ack_of(*operations) if each is sender else relay_of(*operations)
        assert each.receive() == expected


def test_building_a_snapshot_does_not_hold_up_editing(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        with postgres.transaction():
            # The snapshot cannot be saved until this ends.
            postgres.execute("LOCK TABLE snapshots IN SHARE MODE")
            edit_a_lot(author)
            _wait_for_blocked_build(postgres)

            # Not in the server itself, where reading a long trip would hold up everyone.
            assert f"build-snapshot {trip_id}" in _list_child_processes(server)
            with join_trip(server, ada, trip_id) as other:
                day = author.add_day()
                author.send_operations(day)
                assert author.receive() == ack_of(day)
                assert other.receive() == relay_of(day)

        wait_for_snapshot(postgres, trip_id)


def test_a_snapshot_that_could_not_be_built_is_built_later(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        with postgres.transaction():
            postgres.execute("LOCK TABLE snapshots IN SHARE MODE")
            edit_a_lot(author)
            postgres.execute("SELECT pg_terminate_backend(%s)", [_wait_for_blocked_build(postgres)])

        edit_a_lot(author)

        wait_for_snapshot(postgres, trip_id, covering=2 * OPERATIONS_PER_SNAPSHOT)


def test_a_long_trip_without_a_snapshot_gets_one_when_it_is_opened(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author)
        wait_for_snapshot(postgres, trip_id)
    postgres.execute("DELETE FROM snapshots WHERE trip_id = %s", [trip_id])

    with join_trip(server, ada, trip_id):
        wait_for_snapshot(postgres, trip_id)


def test_a_newer_snapshot_replaces_the_one_before(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author)
        first = wait_for_snapshot(postgres, trip_id)
        edit_a_lot(author)
        second = wait_for_snapshot(postgres, trip_id, covering=2 * OPERATIONS_PER_SNAPSHOT)

    assert all(second[replica_id] >= seq for replica_id, seq in first.items())
    with join_trip(server, ada, trip_id) as newcomer:
        assert newcomer.replica.trip() == author.replica.trip()


def test_the_list_of_trips_shows_what_changed_after_a_snapshot(
    server: Server, create_users: CreateUsers, postgres: psycopg.Connection
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as author:
        edit_a_lot(author)
        wait_for_snapshot(postgres, trip_id)
        assert _list_only_trip(server, ada) == {
            "id": trip_id,
            "name": author.replica.trip().name,
            "destination": "Lisbon",
            "start_date": "2027-05-01",
            "day_count": 3,
            "role": "owner",
        }

        renamed = author.replica.set_trip_field("name", "Porto instead", now_ms=now_ms())
        author.send_operations(renamed, author.add_day())
        author.receive()

    listed = _list_only_trip(server, ada)
    assert (listed["name"], listed["day_count"]) == ("Porto instead", 4)


def _list_only_trip(server: Server, user: SignedInUser) -> dict[str, Any]:
    [trip] = json.loads(server.client(user).get("/api/trips").text)
    assert isinstance(trip, dict)
    return trip


def _list_child_processes(server: Server) -> str:
    listed = subprocess.run(
        ["ps", "-A", "-ww", "-o", "ppid=,command="], capture_output=True, text=True, check=True
    )
    parent = str(server.process.pid)
    return "\n".join(line for line in listed.stdout.splitlines() if line.split()[0] == parent)


def _wait_for_blocked_build(postgres: psycopg.Connection) -> int:
    """The database process that waits for this one."""
    deadline = time.monotonic() + BUILD_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        # A transaction otherwise keeps seeing what was going on at its first look.
        postgres.execute("SELECT pg_stat_clear_snapshot()")
        row = postgres.execute(
            """
            SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
            """
        ).fetchone()
        if row:
            return int(row[0])
        time.sleep(0.05)
    pytest.fail("no snapshot is being built")
