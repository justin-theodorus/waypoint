import hashlib
import secrets
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from typing import Annotated

from fastapi import Cookie, HTTPException, status
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool

from waypoint_server.users import User

SESSION_COOKIE = "waypoint_session"
TOKEN_BYTES = 32

type RequireUser = Callable[..., Awaitable[User]]


@dataclass(frozen=True)
class Session:
    token_hash: bytes
    user: User
    seconds_left: float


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


async def find_session(connection: AsyncConnection, token: str) -> Session | None:
    """The session that this token proves, unless it has expired."""
    cursor = await connection.execute(
        """
        SELECT users.id, users.email, extract(epoch FROM expires_at - now())::float8
        FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE token_hash = %s AND expires_at > now()
        """,
        [hash_token(token)],
    )
    row = await cursor.fetchone()
    if row is None:
        return None
    user_id, email, seconds_left = row
    return Session(hash_token(token), User(id=user_id, email=email), seconds_left)


async def end_session(connection: AsyncConnection, token_hash: bytes) -> None:
    await connection.execute("DELETE FROM sessions WHERE token_hash = %s", [token_hash])


async def lock_session(connection: AsyncConnection, token_hash: bytes) -> bool:
    """Whether nobody has ended the session. That stays so until the transaction ends."""
    cursor = await connection.execute(
        "SELECT FROM sessions WHERE token_hash = %s FOR KEY SHARE", [token_hash]
    )
    return cursor.rowcount > 0


async def find_ended_sessions(
    connection: AsyncConnection, token_hashes: Collection[bytes]
) -> set[bytes]:
    """Which of these sessions are not there any more."""
    cursor = await connection.execute(
        "SELECT token_hash FROM sessions WHERE token_hash = ANY(%s)", [list(token_hashes)]
    )
    return set(token_hashes) - {token_hash for (token_hash,) in await cursor.fetchall()}


def user_requirement(postgres: AsyncConnectionPool) -> RequireUser:
    """A dependency that gives the signed-in user, or answers 401."""

    async def require_user(
        waypoint_session: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
    ) -> User:
        if waypoint_session:
            async with postgres.connection() as connection:
                if session := await find_session(connection, waypoint_session):
                    return session.user
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in first.")

    return require_user
