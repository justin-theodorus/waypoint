"""The trip that compose.try.yaml makes for people who try Waypoint."""

import os
import subprocess
import sys
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

import psycopg
import pytest

from .conftest import Server, SignedInUser, StartServer, run_command, sign_in
from .sync_client import ack_of, join_trip, now_ms

SCRIPT = Path(__file__).parents[1] / "simulation" / "sample_trip.py"
ROLES = {"ada": "owner", "grace": "editor", "mary": "editor", "vera": "viewer"}


@pytest.fixture
def sample_env(server_env: dict[str, str]) -> Iterator[dict[str, str]]:
    """A database of its own, because other tests have users with the same emails."""
    url = server_env["WAYPOINT_DATABASE_URL"]
    name = f"sample_{uuid4().hex}"
    with psycopg.connect(url, autocommit=True) as database:
        database.execute(f"CREATE DATABASE {name}")
        env = {**server_env, "WAYPOINT_DATABASE_URL": _with_database(url, name)}
        try:
            run_command(env, "migrate")
            yield env
        finally:
            database.execute(f"DROP DATABASE {name} WITH (FORCE)")


@pytest.fixture
def sample_server(sample_env: dict[str, str], start_server: StartServer) -> Server:
    _make_sample_trip(sample_env)
    return start_server(WAYPOINT_DATABASE_URL=sample_env["WAYPOINT_DATABASE_URL"])


def test_the_sample_people_sign_in_with_a_code_and_share_a_trip(sample_server: Server) -> None:
    found = {}
    for name, role in ROLES.items():
        [trip] = sign_in(sample_server, f"{name}@example.com").get("/api/trips").json()
        assert trip["role"] == role
        assert date.fromisoformat(trip["start_date"]) > date.today()
        found[trip["id"]] = trip["name"]

    assert list(found.values()) == ["Lisbon with friends"]


def test_the_sample_trip_has_something_of_everything(sample_server: Server) -> None:
    ada, trip_id = _sign_in_as_ada(sample_server)

    with join_trip(sample_server, ada, trip_id) as connection:
        trip, deleted = connection.replica.trip(), connection.replica.deleted()

    stops = [*trip.ideas, *(stop for day in trip.days for stop in day.stops)]
    assert all(stop.name for stop in stops)
    assert all(day.stops for day in trip.days)
    assert trip.ideas
    assert any(stop.yes_votes for stop in trip.ideas)
    assert any(stop.no_votes for stop in trip.ideas)
    assert any(stop.location for stop in stops)
    assert deleted.stops
    assert any(each.member == ada.id for each in trip.travellers)
    assert any(each.member is None for each in trip.travellers)
    assert len({balance.currency for balance in trip.balances}) > 1


def test_making_it_again_changes_nothing_that_people_did(
    sample_server: Server, sample_env: dict[str, str]
) -> None:
    ada, trip_id = _sign_in_as_ada(sample_server)
    with join_trip(sample_server, ada, trip_id) as connection:
        rename = connection.replica.set_trip_field("name", "Our trip", now_ms=now_ms())
        connection.send_operations(rename)
        while connection.receive() != ack_of(rename):
            pass
        before = connection.replica.version_vector()

    _make_sample_trip(sample_env)

    [trip] = sample_server.client(ada).get("/api/trips").json()
    assert (trip["id"], trip["name"]) == (trip_id, "Our trip")
    with join_trip(sample_server, ada, trip_id) as connection:
        assert connection.replica.version_vector() == before


def test_making_it_again_does_not_bring_back_a_deleted_one(
    sample_server: Server, sample_env: dict[str, str]
) -> None:
    ada, trip_id = _sign_in_as_ada(sample_server)
    client = sample_server.client(ada)
    assert client.delete(f"/api/trips/{trip_id}").status_code == 204

    _make_sample_trip(sample_env)

    assert client.get("/api/trips").json() == []


def test_it_is_not_made_in_a_public_database(
    sample_env: dict[str, str], start_server: StartServer
) -> None:
    result = _run_script(sample_env, WAYPOINT_LOCAL="")

    assert result.returncode != 0
    server = start_server(WAYPOINT_DATABASE_URL=sample_env["WAYPOINT_DATABASE_URL"])
    assert sign_in(server, "ada@example.com").get("/api/trips").json() == []


def _make_sample_trip(env: dict[str, str]) -> None:
    result = _run_script(env)
    assert result.returncode == 0, result.stderr


def _run_script(env: dict[str, str], **more: str) -> subprocess.CompletedProcess[str]:
    # As in the container, which has no other settings.
    only = {
        "PATH": os.environ["PATH"],
        "WAYPOINT_DATABASE_URL": env["WAYPOINT_DATABASE_URL"],
        "WAYPOINT_LOCAL": "1",
        **more,
    }
    return subprocess.run(
        [sys.executable, SCRIPT], env=only, capture_output=True, text=True, check=False
    )


def _sign_in_as_ada(server: Server) -> tuple[SignedInUser, str]:
    client = sign_in(server, "ada@example.com")
    user = client.get("/api/me").json()
    [trip] = client.get("/api/trips").json()
    session = client.cookies["waypoint_session"]
    return SignedInUser(user["id"], user["email"], session), trip["id"]


def _with_database(url: str, name: str) -> str:
    return urlunsplit(urlsplit(url)._replace(path=f"/{name}"))
