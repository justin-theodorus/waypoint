import hashlib
import secrets
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import Cookie, HTTPException, status
from psycopg import AsyncConnection
from psycopg.rows import class_row
from psycopg_pool import AsyncConnectionPool

from waypoint_server.users import User

SESSION_COOKIE = "waypoint_session"
TOKEN_BYTES = 32

type RequireUser = Callable[..., Awaitable[User]]


def new_token() -> str:
    return secrets.token_urlsafe(TOKEN_BYTES)


def hash_token(token: str) -> bytes:
    """What the database keeps, so that reading it lets nobody sign in or join a trip."""
    return hashlib.sha256(token.encode()).digest()


async def create_session(connection: AsyncConnection, user: User, lifetime_seconds: int) -> str:
    """Start a session and return the token that proves it."""
    token = new_token()
    await connection.execute("DELETE FROM sessions WHERE expires_at <= now()")
    await connection.execute(
        """
        INSERT INTO sessions (token_hash, user_id, expires_at)
        VALUES (%s, %s, now() + make_interval(secs => %s))
        """,
        [hash_token(token), user.id, lifetime_seconds],
    )
    return token


async def find_user_by_session(connection: AsyncConnection, token: str) -> User | None:
    async with connection.cursor(row_factory=class_row(User)) as cursor:
        await cursor.execute(
            """
            SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
            WHERE token_hash = %s AND expires_at > now()
            """,
            [hash_token(token)],
        )
        return await cursor.fetchone()


def user_requirement(postgres: AsyncConnectionPool) -> RequireUser:
    """A dependency that gives the signed-in user, or answers 401."""

    async def require_user(
        waypoint_session: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
    ) -> User:
        if waypoint_session:
            async with postgres.connection() as connection:
                if user := await find_user_by_session(connection, waypoint_session):
                    return user
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in first.")

    return require_user
