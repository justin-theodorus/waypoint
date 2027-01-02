"""The traces of operations, as a collector gets them from real servers."""

from collections.abc import Iterator
from urllib.parse import urlsplit

import psycopg
import pytest
from redis import Redis
from waypoint_core import operation_to_json

from .conftest import AddMember, CreateUsers, Server, StartServer, sign_in
from .sync_client import (
    TRIP,
    ack_of,
    create_trip,
    end_blocked_connection,
    join_trip,
    now_ms,
    relay_of,
)
from .trace_collector import CollectedSpan, TraceCollector, paths, run_trace_collector

ACCEPT = "accept operations"
SEND_ON = f"{ACCEPT} > send to other servers"
TAKE = f"{SEND_ON} > take from another server"
OWN_SERVER = [
    ACCEPT,
    f"{ACCEPT} > acknowledge",
    f"{ACCEPT} > check",
    f"{ACCEPT} > persist",
    f"{ACCEPT} > send to a connection",
    SEND_ON,
]
LINKED = "Messages from other servers get through"


@pytest.fixture
def collector() -> Iterator[TraceCollector]:
    with run_trace_collector() as running:
        yield running


def _start_linked(start_server: StartServer, env: dict[str, str]) -> Server:
    server = start_server(**env)
    server.wait_for_log(LINKED)
    return server


def _named(spans: list[CollectedSpan], name: str) -> list[CollectedSpan]:
    return [span for span in spans if span.name == name]


def test_one_trace_follows_operations_to_members_on_two_servers(
    collector: TraceCollector,
    start_server: StartServer,
    create_users: CreateUsers,
    add_member: AddMember,
) -> None:
    here, there = (_start_linked(start_server, collector.env()) for _ in range(2))
    [ada, grace] = create_users(2)
    trip_id = create_trip(here, ada)
    add_member(trip_id, grace)

    with (
        join_trip(here, ada, trip_id) as author,
        join_trip(here, grace, trip_id) as near,
        join_trip(there, grace, trip_id) as far,
        join_trip(there, ada, trip_id) as also_far,
    ):
        # Sent together, so they are one trace.
        days = author.add_day(), author.add_day()
        author.send_operations(*days)
        assert author.receive() == ack_of(*days)
        for other in (near, far, also_far):
            assert other.receive() == relay_of(*days)

        spans = collector.wait_for_trace(9)

    assert paths(spans) == sorted([*OWN_SERVER, TAKE, *[f"{TAKE} > send to a connection"] * 2])
    [accepted] = _named(spans, ACCEPT)
    [taken] = _named(spans, "take from another server")
    assert accepted.server != taken.server
    children = [span for span in spans if span.parent_id == taken.span_id]
    assert [span.server for span in children] == [taken.server] * 2
    assert not [span for span in spans if span.error]
    # It starts when the server received them, so it covers the steps before the relay.
    [checked], [persisted] = _named(spans, "check"), _named(spans, "persist")
    assert accepted.seconds > checked.seconds + persisted.seconds


@pytest.mark.parametrize(("first", "second", "is_traced"), [(1, 0, True), (0, 1, False)])
def test_the_server_that_accepts_operations_decides_whether_they_are_traced(
    first: int,
    second: int,
    is_traced: bool,
    collector: TraceCollector,
    start_server: StartServer,
    create_users: CreateUsers,
) -> None:
    """Otherwise sampling would leave traces with gaps."""
    here, there = (_start_linked(start_server, collector.env(ratio)) for ratio in (first, second))
    [ada] = create_users(1)
    trip_id = create_trip(here, ada)

    with join_trip(here, ada, trip_id) as author, join_trip(there, ada, trip_id) as other:
        day = author.add_day()
        author.send_operations(day)
        assert other.receive() == relay_of(day)
        assert author.receive() == ack_of(day)
        if not is_traced:
            # From the other side, to have something to wait for.
            answer = other.add_day()
            other.send_operations(answer)
            assert author.receive() == relay_of(answer)

        spans = collector.wait_for_trace(7)

    [accepted] = _named(spans, ACCEPT)
    [taken] = _named(spans, "take from another server")
    assert accepted.server != taken.server
    assert len(spans) == 7


def test_operations_arrive_the_same_without_tracing(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    """Also if the collector is away, or if only one of the servers traces."""
    traced = _start_linked(start_server, {"WAYPOINT_TRACES_URL": "http://127.0.0.1:1/v1/traces"})
    untraced = _start_linked(start_server, {})
    [ada] = create_users(1)
    trip_id = create_trip(traced, ada)

    with join_trip(traced, ada, trip_id) as one, join_trip(untraced, ada, trip_id) as other:
        for author, reader in ((one, other), (other, one)):
            day = author.add_day()
            author.send_operations(day)
            assert author.receive() == ack_of(day)
            assert reader.receive() == relay_of(day)


def test_a_trace_shows_that_operations_did_not_reach_other_servers(
    collector: TraceCollector, start_server: StartServer, create_users: CreateUsers
) -> None:
    server = start_server(**collector.env(), WAYPOINT_REDIS_URL="redis://127.0.0.1:1")
    [ada] = create_users(1)

    with join_trip(server, ada, create_trip(server, ada)) as author:
        day = author.add_day()
        author.send_operations(day)
        assert author.receive() == ack_of(day)

        spans = collector.wait_for_trace(5)

    [lost] = _named(spans, "send to other servers")
    assert lost.error == "ConnectionError"
    assert [span.name for span in spans if span.error] == ["send to other servers"]


def test_traces_name_nobody_and_nothing_of_a_trip(
    collector: TraceCollector,
    start_server: StartServer,
    create_users: CreateUsers,
    add_member: AddMember,
    postgres_url: str,
    redis_url: str,
) -> None:
    env = {
        **collector.env(),
        # With these, FastAPI by itself exports the address of every request.
        "FASTAPI_OTEL_AUTO_CONFIGURE": "true",
        "OTEL_EXPORTER_OTLP_ENDPOINT": collector.url,
    }
    server = _start_linked(start_server, env)
    [ada, vera] = create_users(2)
    code_client = sign_in(server, "ada.lovelace@example.com")
    trip_id = create_trip(server, ada)
    add_member(trip_id, vera, "viewer")
    assert server.client(ada).get(f"/api/trips/{trip_id}/members").status_code == 200
    name = {"display_name": "Countess"}
    response = server.client(ada).put(f"/api/users/{ada.id}/display-name", json=name)
    assert response.status_code == 200

    with join_trip(server, ada, trip_id) as author, join_trip(server, vera, trip_id) as viewer:
        accepted = author.replica.set_trip_field("name", "Secret surprise", now_ms=now_ms())
        author.send_operations(accepted)
        assert viewer.receive() == relay_of(accepted)
        assert author.receive() == ack_of(accepted)
        rejected = viewer.add_day()
        viewer.send_operations(rejected)
        assert viewer.receive()["code"] == "rejected"
        author.send({"type": "ops", "ops": [{**operation_to_json(accepted), "secret": "Porto"}]})
        assert author.receive()["code"] == "refused"
        with psycopg.connect(postgres_url, autocommit=True) as postgres, postgres.transaction():
            postgres.execute("SELECT FROM members WHERE trip_id = %s FOR UPDATE", [trip_id])
            author.send_operations(author.add_day())
            end_blocked_connection(postgres)
        assert author.is_closed_by_server()

        spans = collector.wait_until(lambda spans: len(_named(spans, ACCEPT)) == 4)

    failed = [span for span in spans if span.error]
    assert {span.name for span in failed} == {ACCEPT, "persist"}
    assert {span.error for span in failed} == {"AdminShutdown"}
    private = [
        *(trip_id, accepted.id.replica_id, rejected.id.replica_id),
        *("Countess", "Secret", "Porto", TRIP["name"], TRIP["destination"], TRIP["start_date"]),
        *("SELECT", "INSERT", "lovelace", str(code_client.cookies["waypoint_session"])),
        *(urlsplit(postgres_url).netloc, urlsplit(redis_url).netloc),
    ]
    for user in (ada, vera):
        private += [user.id, user.email, user.session]
    collected = b"".join(collector.bodies)
    assert ACCEPT.encode() in collected
    assert [value for value in private if value.encode() in collected] == []


def test_a_server_without_the_trip_open_adds_nothing_to_the_trace(
    collector: TraceCollector, start_server: StartServer, create_users: CreateUsers
) -> None:
    here, there = (_start_linked(start_server, collector.env()) for _ in range(2))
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
        # Messages between servers keep their order, so the one about Lisbon came before.
        assert watcher.receive() == relay_of(day)

        spans = collector.wait_until(lambda spans: len(spans) >= 5 + 7)

    assert len(_named(spans, ACCEPT)) == 2
    assert len(_named(spans, "take from another server")) == 1


def test_a_message_without_a_trace_starts_none(
    collector: TraceCollector, start_server: StartServer, create_users: CreateUsers, redis_url: str
) -> None:
    """A server of an earlier version sends such messages during an update."""
    server = _start_linked(start_server, collector.env())
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with join_trip(server, ada, trip_id) as author, Redis.from_url(redis_url) as redis:
        for traceparent in ("", '"traceparent": null,', '"traceparent": "x",'):
            redis.publish(
                "waypoint:servers",
                f'{{"server": "x", {traceparent} "type": "relay", "trip_id": "{trip_id}",'
                ' "text": "{\\"type\\": \\"ops\\", \\"ops\\": []}"}',
            )
            assert author.receive() == {"type": "ops", "ops": []}
        day = author.add_day()
        author.send_operations(day)
        assert author.receive() == ack_of(day)

        assert len(collector.wait_for_trace(5)) == 5


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("WAYPOINT_TRACES_URL", "tempo:4318"),
        ("WAYPOINT_TRACES_URL", "http:///v1/traces"),
        ("WAYPOINT_TRACE_RATIO", "1.5"),
        ("WAYPOINT_TRACE_RATIO", "0,1"),
        ("WAYPOINT_TRACE_RATIO", "nan"),
    ],
)
def test_unusable_settings_are_refused_at_the_start(
    start_server: StartServer, name: str, value: str
) -> None:
    with pytest.raises(pytest.fail.Exception, match=f"{name} must"):
        start_server(**{name: value})
