"""Who is on a trip right now, as its members see each other over the network."""

import contextlib
import time
from collections.abc import Callable, Iterator, Mapping
from dataclasses import asdict, dataclass, field
from typing import Any

import pytest
from websockets.exceptions import ConnectionClosed

from .conftest import AddMember, CreateUsers, Server, SignedInUser, StartServer
from .sync_client import Connection, ack_of, create_trip, join_trip, now_ms, relay_of

TIMEOUT_SECONDS = 10
CENTRE = {"x": 0.5, "y": 0.5}

type Person = Mapping[str, Any]


@dataclass
class Watcher:
    """What one connection shows of the others, as a board keeps it."""

    connection: Connection
    people: dict[str, Person] = field(default_factory=dict)
    message_count: int = 0

    def take(self, message: Mapping[str, Any]) -> None:
        if message["type"] != "presence":
            return
        self.message_count += 1
        self.people |= {person["id"]: person for person in message["people"]}
        for connection_id in message["left"]:
            del self.people[connection_id]

    def wait_until(self, is_right: Callable[[list[Person]], bool]) -> None:
        deadline = time.monotonic() + TIMEOUT_SECONDS
        while not is_right(list(self.people.values())):
            assert time.monotonic() < deadline, self.people
            with contextlib.suppress(TimeoutError):
                self.take(self.connection.receive())

    def wait_for_users(self, *users: SignedInUser) -> None:
        expected = sorted(user.id for user in users)
        self.wait_until(lambda people: sorted(each["user_id"] for each in people) == expected)

    def wait_for(self, user: SignedInUser, **shown: object) -> None:
        expected = {"user_id": user.id, "place": None, "dragging": None, "pointer": None, **shown}
        self.wait_until(
            lambda people: [{key: each[key] for key in expected} for each in people] == [expected]
        )


@contextlib.contextmanager
def be_on(server: Server, user: SignedInUser, trip_id: str) -> Iterator[Watcher]:
    """Open the trip as a page does, so that the others see it."""
    with join_trip(server, user, trip_id) as connection:
        connection.show()
        yield Watcher(connection)


def first_day(watcher: Watcher) -> dict[str, object]:
    return {"type": "day", "id": asdict(watcher.connection.replica.trip().days[0].id)}


@pytest.fixture
def servers(start_server: StartServer) -> tuple[Server, Server]:
    both = tuple(start_server(WAYPOINT_PRESENCE_CHECK_SECONDS="1") for _ in range(2))
    for server in both:
        server.wait_for_log("Messages from other servers get through")
    here, there = both
    return here, there


@pytest.fixture(params=["one server", "two servers"])
def sides(request: pytest.FixtureRequest) -> tuple[Server, Server]:
    """The servers of two members, which can be the same one."""
    if request.param == "one server":
        server: Server = request.getfixturevalue("server")
        return server, server
    both: tuple[Server, Server] = request.getfixturevalue("servers")
    return both


def test_members_see_each_other_come_move_and_leave(
    sides: tuple[Server, Server], create_users: CreateUsers, add_member: AddMember
) -> None:
    here, there = sides
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with be_on(here, ada, trip_id) as first:
        with be_on(there, grace, trip_id) as second:
            first.wait_for(grace)
            second.wait_for(ada)

            day = first_day(second)
            second.connection.show(day, CENTRE)
            first.wait_for(grace, place=day, pointer=CENTRE)
            second.connection.show(day, CENTRE, dragging=day)
            first.wait_for(grace, place=day, pointer=CENTRE, dragging=day)
            second.connection.show(day)
            first.wait_for(grace, place=day)
        first.wait_for_users()


def test_someone_who_comes_later_sees_where_everyone_is(
    sides: tuple[Server, Server], create_users: CreateUsers
) -> None:
    here, there = sides
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with be_on(here, ada, trip_id) as first:
        day = first_day(first)
        first.connection.show(day)
        time.sleep(0.5)
        with be_on(there, ada, trip_id) as second:
            second.wait_for(ada, place=day)
            [shown] = second.people.values()
            assert 0 < now_ms() - shown["moved_at"] < 60_000


def test_a_viewer_has_no_pointer_and_drags_nothing(
    sides: tuple[Server, Server], create_users: CreateUsers, add_member: AddMember
) -> None:
    here, there = sides
    [ada, vera] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, vera, "viewer")
    role = f"/api/trips/{trip_id}/members/{vera.id}"

    with be_on(here, ada, trip_id) as owner, be_on(there, vera, trip_id) as viewer:
        day = first_day(viewer)
        viewer.connection.show(day, CENTRE, dragging=day)
        owner.wait_for(vera, place=day)

        assert here.client(ada).patch(role, json={"role": "editor"}).status_code == 204
        viewer.connection.show(day, CENTRE, dragging=day)
        owner.wait_for(vera, place=day, pointer=CENTRE, dragging=day)

        assert here.client(ada).patch(role, json={"role": "viewer"}).status_code == 204
        owner.wait_for(vera, place=day)


def test_someone_who_is_removed_leaves_at_once_and_hears_nothing_more(
    sides: tuple[Server, Server], create_users: CreateUsers, add_member: AddMember
) -> None:
    here, there = sides
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with be_on(here, ada, trip_id) as staying, be_on(there, grace, trip_id) as former:
        staying.wait_for(grace)
        former.wait_for(ada)
        response = here.client(ada).delete(f"/api/trips/{trip_id}/members/{grace.id}")
        assert response.status_code == 204

        staying.wait_for_users()
        staying.connection.show(first_day(staying), CENTRE)
        with contextlib.suppress(ConnectionClosed):
            while message := former.connection.receive():
                assert message["type"] in ("error", "presence_check")


def test_presence_is_by_whoever_is_signed_in(server: Server, create_users: CreateUsers) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)

    with be_on(server, ada, trip_id) as first, be_on(server, ada, trip_id) as second:
        second.connection.show(None, user_id=grace.id, user=grace.id, id="made up", note="hello")

        first.wait_for(ada)
        [shown] = first.people.values()
        assert set(shown) == {"id", "user_id", "place", "dragging", "pointer", "moved_at"}
        assert shown["id"] != "made up"


def test_only_those_who_show_themselves_see_the_others(
    server: Server, create_users: CreateUsers
) -> None:
    """The board also connects to trips that no page shows."""
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with (
        be_on(server, ada, trip_id) as first,
        join_trip(server, ada, trip_id) as background,
        be_on(server, ada, trip_id) as second,
    ):
        first.wait_for_users(ada)
        second.wait_for_users(ada)

        day = background.add_day()
        background.send_operations(day)
        assert background.receive() == ack_of(day)


def test_someone_with_very_many_connections_is_shown_only_so_often(
    server: Server, create_users: CreateUsers, add_member: AddMember
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)
    add_member(trip_id, grace)

    with be_on(server, ada, trip_id) as watcher, contextlib.ExitStack() as many:
        for _ in range(12):
            many.enter_context(be_on(server, grace, trip_id))
        watcher.wait_for_users(*[grace] * 10)
        with be_on(server, ada, trip_id):
            watcher.wait_for_users(ada, *[grace] * 10)


def test_presence_stays_on_its_own_trip(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    lisbon, porto = create_trip(server, ada), create_trip(server, ada)

    with (
        be_on(server, ada, porto),
        be_on(server, ada, lisbon) as first,
        be_on(server, ada, lisbon) as second,
    ):
        second.connection.show(first_day(second))

        first.wait_for(ada, place=first_day(second))


def test_someone_who_moves_a_lot_is_relayed_at_a_limited_rate(
    sides: tuple[Server, Server], create_users: CreateUsers
) -> None:
    here, there = sides
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with be_on(here, ada, trip_id) as watcher, be_on(there, ada, trip_id) as mover:
        watcher.wait_for_users(ada)
        day = first_day(mover)
        started = time.monotonic()
        for step in range(2_000):
            mover.connection.show(day, {"x": step / 2_000, "y": 0})
        added = mover.connection.add_day()
        mover.connection.send_operations(added)
        last = {"x": 1, "y": 1}
        mover.connection.show(day, last)

        while (message := watcher.connection.receive())["type"] != "ops":
            watcher.take(message)
        assert message == relay_of(added)
        watcher.wait_for(ada, place=day, pointer=last)
        elapsed = time.monotonic() - started
        assert watcher.message_count <= elapsed * 10 + 3


def test_presence_is_not_an_operation(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with be_on(server, ada, trip_id) as first, be_on(server, ada, trip_id) as second:
        before = first.connection.replica.version_vector()
        second.connection.show(first_day(second), CENTRE)
        first.wait_for(ada, place=first_day(second), pointer=CENTRE)

    with join_trip(server, ada, trip_id) as connection:
        assert connection.replica.version_vector() == before


def test_someone_who_stops_answering_disappears_until_they_answer_again(
    servers: tuple[Server, Server], create_users: CreateUsers
) -> None:
    """A lost connection stays open on the server for a while."""
    here, there = servers
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with be_on(here, ada, trip_id) as first, be_on(there, ada, trip_id) as silent:
        first.wait_for_users(ada)
        keep_answering_until(first, lambda: not first.people)

        silent.connection.show(first_day(silent))
        keep_answering_until(first, lambda: len(first.people) == 1)


def test_the_people_of_a_killed_server_disappear(
    servers: tuple[Server, Server], create_users: CreateUsers
) -> None:
    here, killed = servers
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with (
        be_on(here, ada, trip_id) as staying,
        be_on(here, ada, trip_id) as other,
        contextlib.suppress(ConnectionClosed),
        be_on(killed, ada, trip_id),
    ):
        staying.wait_for_users(ada, ada)
        killed.kill()

        keep_answering_until(staying, lambda: len(staying.people) == 1, other)


def test_people_stay_as_long_as_they_answer(
    servers: tuple[Server, Server], create_users: CreateUsers
) -> None:
    here, there = servers
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with be_on(here, ada, trip_id) as first, be_on(there, ada, trip_id) as second:
        first.wait_for_users(ada)
        second.wait_for_users(ada)
        before = first.message_count, second.message_count
        # Longer than someone silent stays.
        until = time.monotonic() + 5
        keep_answering_until(first, lambda: time.monotonic() > until, second)

        assert (first.message_count, second.message_count) == before


def keep_answering_until(watcher: Watcher, is_done: Callable[[], bool], *others: Watcher) -> None:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while not is_done():
        assert time.monotonic() < deadline, watcher.people
        for each in (watcher, *others):
            message = each.connection.receive()
            each.take(message)
            if message["type"] == "presence_check":
                each.connection.show()


DAY: dict[str, Any] = {"type": "day", "id": {"replica_id": "a", "seq": 1}}
NONSENSE: list[dict[str, object]] = [
    {"place": "day 1"},
    {"place": {**DAY, "type": "trip"}},
    {"place": {"id": DAY["id"]}},
    {"place": {"type": "day"}},
    {"place": {**DAY, "id": {"replica_id": "A", "seq": 1}}},
    {"place": {**DAY, "id": {"replica_id": "a" * 65, "seq": 1}}},
    {"place": {**DAY, "id": {"replica_id": "a", "seq": 0}}},
    {"dragging": True},
    {"pointer": {"x": 0, "y": 0}},
    {"place": DAY, "pointer": {"x": 0}},
    {"place": DAY, "pointer": {"x": 0, "y": 1.5}},
    {"place": DAY, "pointer": {"x": 0, "y": float("nan")}},
    {"place": DAY, "pointer": {"x": 0, "y": True}},
]


def test_presence_that_makes_no_sense_ends_the_connection(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    for presence in NONSENSE:
        with join_trip(server, ada, trip_id) as connection:
            connection.send({"type": "presence", **presence})

            assert connection.receive()["code"] == "malformed", presence
            assert connection.is_closed_by_server()
