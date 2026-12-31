"""Command line: run the server, prepare the database, create test users, add members and build
snapshots."""

import argparse
import asyncio
import json
import os
import signal
import sys

import uvicorn
from psycopg import AsyncConnection
from psycopg.errors import CheckViolation, ForeignKeyViolation, UniqueViolation
from pydantic import TypeAdapter

from waypoint_server.members import Role, add_member
from waypoint_server.migrate import migrate
from waypoint_server.rooms import MAX_MESSAGE_BYTES
from waypoint_server.sessions import create_session
from waypoint_server.settings import Settings, load_settings
from waypoint_server.snapshots import BUILD_TIMEOUT_SECONDS, build_snapshot
from waypoint_server.users import Email, find_or_create_user
from waypoint_server.websocket_protocol import CuttableProtocol

BUILD_NICENESS = 10


def main() -> None:
    parser = argparse.ArgumentParser(prog="waypoint-server", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="run the sync server")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000, help="0 picks a free one")
    serve.add_argument("--fd", type=int, help="use this open socket instead of a host and port")
    serve.add_argument("--reload", action="store_true", help="start again when the code changes")
    commands.add_parser("migrate", help="apply new database migrations")
    create_user = commands.add_parser(
        "create-user",
        help="create test users and sign them in",
        description="Prints one JSON object per email. Its session is the value of the "
        "waypoint_session cookie. An existing user gets a new session.",
    )
    create_user.add_argument("email", nargs="+", type=_email)
    new_member = commands.add_parser(
        "add-member",
        help="add someone to a trip",
        description="Creates the user if they have never signed in.",
    )
    new_member.add_argument("trip_id", help="the last part of the trip's address")
    new_member.add_argument("email", type=_email)
    new_member.add_argument("--role", choices=["editor", "viewer"], default="editor")
    new_snapshot = commands.add_parser(
        "build-snapshot",
        help="build a snapshot of a trip now",
        description="The server does this by itself, by running this command.",
    )
    new_snapshot.add_argument("trip_id", help="the last part of the trip's address")
    arguments = parser.parse_args()

    settings = load_settings()
    if arguments.command == "serve":
        _serve(arguments, settings.ping_seconds)
    elif arguments.command == "migrate":
        asyncio.run(_migrate(settings))
    elif arguments.command == "add-member":
        asyncio.run(_add_member(settings, arguments.trip_id, arguments.email, arguments.role))
    elif arguments.command == "build-snapshot":
        asyncio.run(_build_snapshot(settings, arguments.trip_id))
    else:
        asyncio.run(_create_users(settings, arguments.email))


def _email(value: str) -> str:
    return TypeAdapter[str](Email).validate_python(value)


def _serve(arguments: argparse.Namespace, ping_seconds: int) -> None:
    uvicorn.run(
        "waypoint_server.app:create_app",
        factory=True,
        host=arguments.host,
        port=arguments.port,
        fd=arguments.fd,
        reload=arguments.reload,
        ws=CuttableProtocol,
        ws_max_size=MAX_MESSAGE_BYTES,
        ws_ping_interval=ping_seconds,
        ws_ping_timeout=ping_seconds,
    )


async def _migrate(settings: Settings) -> None:
    async with await AsyncConnection.connect(settings.database_url) as connection:
        for name in await migrate(connection):
            print(f"applied {name}")


async def _create_users(settings: Settings, emails: list[str]) -> None:
    async with await AsyncConnection.connect(settings.database_url) as connection:
        for email in emails:
            async with connection.transaction():
                user = await find_or_create_user(connection, email)
                session = await create_session(connection, user, settings.session_lifetime_seconds)
            print(json.dumps({"id": user.id, "email": user.email, "session": session}))


async def _add_member(settings: Settings, trip_id: str, email: str, role: Role) -> None:
    async with await AsyncConnection.connect(settings.database_url) as connection:
        try:
            async with connection.transaction():
                user = await find_or_create_user(connection, email)
                await add_member(connection, trip_id, user, role)
        except (ForeignKeyViolation, CheckViolation):
            sys.exit(f"there is no trip {trip_id}")
        except UniqueViolation:
            sys.exit(f"{email} is already a member")
    print(f"added {email} as {role}")


async def _build_snapshot(settings: Settings, trip_id: str) -> None:
    # Whoever is editing on this machine goes first.
    os.nice(BUILD_NICENESS)
    # Ends this process, also when the server that started it is gone.
    signal.alarm(BUILD_TIMEOUT_SECONDS)
    async with await AsyncConnection.connect(settings.database_url) as connection:
        await build_snapshot(connection, trip_id)


if __name__ == "__main__":
    main()
