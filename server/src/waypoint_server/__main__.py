"""Command line: prepare the database, and create users without email."""

import argparse
import asyncio
import json

from psycopg import AsyncConnection
from pydantic import TypeAdapter

from waypoint_server.migrate import migrate
from waypoint_server.sessions import create_session
from waypoint_server.settings import Settings, load_settings
from waypoint_server.users import Email, find_or_create_user


def main() -> None:
    parser = argparse.ArgumentParser(prog="waypoint-server", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("migrate", help="apply new database migrations")
    create_user = commands.add_parser(
        "create-user",
        help="create test users and sign them in",
        description="Prints one JSON object per email. Its session is the value of the "
        "waypoint_session cookie. An existing user gets a new session.",
    )
    create_user.add_argument("email", nargs="+", type=_email)
    arguments = parser.parse_args()

    settings = load_settings()
    if arguments.command == "migrate":
        asyncio.run(_migrate(settings))
    else:
        asyncio.run(_create_users(settings, arguments.email))


def _email(value: str) -> str:
    return TypeAdapter[str](Email).validate_python(value)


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


if __name__ == "__main__":
    main()
