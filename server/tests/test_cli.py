import json

from .conftest import Server, run_command, sign_in


def test_created_users_are_signed_in_without_email(
    server: Server, server_env: dict[str, str]
) -> None:
    printed = run_command(server_env, "create-user", "Load-1@example.com", "load-2@example.com")

    users = [json.loads(line) for line in printed.splitlines()]
    assert [user["email"] for user in users] == ["load-1@example.com", "load-2@example.com"]
    for user in users:
        client = server.client()
        client.cookies.set("waypoint_session", user["session"])
        assert client.get("/api/me").json() == {"id": user["id"], "email": user["email"]}


def test_creating_a_user_who_exists_keeps_them(server: Server, server_env: dict[str, str]) -> None:
    existing = sign_in(server, "existing@example.com").get("/api/me").json()

    printed = run_command(server_env, "create-user", "existing@example.com")

    assert json.loads(printed)["id"] == existing["id"]


def test_migrating_again_changes_nothing(server: Server, server_env: dict[str, str]) -> None:
    before = sign_in(server, "migrated@example.com")

    run_command(server_env, "migrate")

    assert before.get("/api/me").status_code == 200
