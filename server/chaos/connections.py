"""The connections of the servers to Postgres, which show whether it was away for them."""

import asyncio
import time
from datetime import datetime

from psycopg import AsyncConnection

# Postgres ends the process of a connection soon after that was closed.
END_TIMEOUT_SECONDS = 10
POLL_SECONDS = 0.1

type ServerConnections = frozenset[tuple[int, datetime]]
"""The process of each in Postgres and when it began, because a new one can get the same number."""


async def read_server_connections(database_url: str) -> ServerConnections:
    async with await AsyncConnection.connect(database_url, autocommit=True) as database:
        cursor = await database.execute(
            """
            SELECT pid, backend_start FROM pg_stat_activity
            WHERE backend_type = 'client backend' AND datname = current_database()
                AND pid <> pg_backend_pid()
            """
        )
        return frozenset(await cursor.fetchall())


async def have_all_ended(database_url: str, before: ServerConnections) -> bool:
    """Whether none of them is left. If there were none, nothing shows that Postgres was away.

    A server keeps its connections until something ends them, whether or not it uses them.
    """
    deadline = time.monotonic() + END_TIMEOUT_SECONDS
    while before & await read_server_connections(database_url):
        if time.monotonic() > deadline:
            return False
        await asyncio.sleep(POLL_SECONDS)
    return bool(before)
