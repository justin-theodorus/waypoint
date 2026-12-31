import subprocess
import sys
from uuid import uuid4

import pytest

from .conftest import CreateUsers, Server, run_command, sign_in
from .sync_client import create_trip, join_trip


def test_an_added_member_sees_and_opens_the_trip(
    server: Server, server_env: dict[str, str], create_users: CreateUsers
) -> None:
    [ada, grace] = create_users(2)
    trip_id = create_trip(server, ada)

    run_command(server_env, "add-member", trip_id, grace.email)

    client = server.client()
    client.cookies.set("waypoint_session", grace.session)
    [listed] = client.get("/api/trips").json()
    assert (listed["id"], listed["role"]) == (trip_id, "editor")
    with join_trip(server, grace, trip_id) as connection:
        assert len(connection.replica.trip().days) == 3


def test_someone_can_be_added_before_they_first_sign_in(
    server: Server, server_env: dict[str, str], create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    run_command(server_env, "add-member", trip_id, "Newcomer@example.com", "--role", "viewer")

    [listed] = sign_in(server, "newcomer@example.com").get("/api/trips").json()
    assert (listed["id"], listed["role"]) == (trip_id, "viewer")


@pytest.mark.parametrize("trip_id", [uuid4().hex, "lisbon"])
def test_adding_someone_to_an_unknown_trip_fails(
    server_env: dict[str, str], create_users: CreateUsers, trip_id: str
) -> None:
    [ada] = create_users(1)

    assert _failure(server_env, trip_id, ada.email) == f"there is no trip {trip_id}\n"


def test_adding_the_owner_again_leaves_them_the_owner(
    server: Server, server_env: dict[str, str], create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    assert _failure(server_env, trip_id, ada.email) == f"{ada.email} is already a member\n"

    client = server.client()
    client.cookies.set("waypoint_session", ada.session)
    assert client.get("/api/trips").json()[0]["role"] == "owner"


def _failure(env: dict[str, str], trip_id: str, email: str) -> str:
    result = subprocess.run(
        [sys.executable, "-m", "waypoint_server", "add-member", trip_id, email],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0
    return result.stderr
