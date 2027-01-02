import hmac
import logging
import secrets
from typing import Annotated

from fastapi import APIRouter, Cookie, HTTPException, Request, Response, status
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, StringConstraints
from redis.asyncio import Redis

from waypoint_server.mail import MailError, code_sender
from waypoint_server.rate_limit import RateLimit, client_address, spend
from waypoint_server.rooms import Rooms
from waypoint_server.sessions import (
    SESSION_COOKIE,
    create_session,
    end_session,
    hash_token,
    new_token,
)
from waypoint_server.settings import Settings
from waypoint_server.users import Email, NamedUser, find_named_user, find_or_create_user

CODE_DIGITS = 8
GUESSES_PER_CODE = 5
HOUR = 60 * 60
CODES_PER_ADDRESS = RateLimit("codes-address", 20, HOUR)
CODES_PER_EMAIL_AND_ADDRESS = RateLimit("codes-email-address", 5, HOUR)
# Higher, so that one person asking for someone else's codes does not lock them out.
CODES_PER_EMAIL = RateLimit("codes-email", 20, HOUR)
GUESSES_PER_ADDRESS = RateLimit("guesses-address", 50, HOUR)

logger = logging.getLogger(__name__)


class CodeRequest(BaseModel):
    email: Email


class Challenge(BaseModel):
    """Proves which browser asked for a code. A code is worthless without it."""

    challenge: str


class CodeEntry(BaseModel):
    challenge: Annotated[str, StringConstraints(max_length=100)]
    code: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)]


def sign_in_routes(
    postgres: AsyncConnectionPool, redis: Redis, settings: Settings, rooms: Rooms
) -> APIRouter:
    router = APIRouter(prefix="/api/sign-in")
    send_code = code_sender(settings.smtp)

    @router.post("/codes", status_code=status.HTTP_201_CREATED)
    async def ask_for_code(body: CodeRequest, request: Request) -> Challenge:
        address = client_address(request)
        # Addresses go first, so that a blocked one cannot use up someone else's codes.
        await spend(redis, CODES_PER_ADDRESS, address)
        await spend(redis, CODES_PER_EMAIL_AND_ADDRESS, f"{body.email} {address}")
        await spend(redis, CODES_PER_EMAIL, body.email)
        challenge = new_token()
        code = f"{secrets.randbelow(10**CODE_DIGITS):0{CODE_DIGITS}d}"
        async with postgres.connection() as connection:
            await _save_code(
                connection, challenge, body.email, code, settings.code_lifetime_seconds
            )
        try:
            await send_code(body.email, code)
        except MailError as error:
            logger.error("%s", error)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "The code could not be sent. Try again later."
            ) from error
        return Challenge(challenge=challenge)

    @router.post("", response_model_exclude_none=True)
    async def enter_code(body: CodeEntry, request: Request, response: Response) -> NamedUser:
        await spend(redis, GUESSES_PER_ADDRESS, client_address(request))
        async with postgres.connection() as connection:
            email = await _use_code(connection, body.challenge, body.code)
            if email is not None:
                user = await find_or_create_user(connection, email)
                token = await create_session(connection, user, settings.session_lifetime_seconds)
                named = await find_named_user(connection, user)
        # Raised only here, because an exception inside the block would undo counting the guess.
        if email is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, "That code is wrong or no longer works."
            )
        response.set_cookie(
            SESSION_COOKIE,
            token,
            max_age=settings.session_lifetime_seconds,
            httponly=True,
            secure=settings.secure_cookies,
            samesite="lax",
        )
        return named

    # Not a POST, which a page elsewhere could send without asking, because this needs no body.
    @router.delete("", status_code=status.HTTP_204_NO_CONTENT)
    async def sign_out(
        response: Response,
        waypoint_session: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
    ) -> None:
        """Also if the session is over, because the answer to an earlier attempt may be lost."""
        if waypoint_session:
            token_hash = hash_token(waypoint_session)
            async with postgres.connection() as connection:
                await end_session(connection, token_hash)
            rooms.end_session(token_hash)
        response.delete_cookie(
            SESSION_COOKIE, httponly=True, secure=settings.secure_cookies, samesite="lax"
        )

    return router


async def _save_code(
    connection: AsyncConnection, challenge: str, email: str, code: str, lifetime_seconds: int
) -> None:
    await connection.execute("DELETE FROM sign_in_codes WHERE expires_at <= now()")
    await connection.execute(
        """
        INSERT INTO sign_in_codes (challenge_hash, email, code_hash, guesses_left, expires_at)
        VALUES (%s, %s, %s, %s, now() + make_interval(secs => %s))
        """,
        [
            hash_token(challenge),
            email,
            _hash_code(challenge, code),
            GUESSES_PER_CODE,
            lifetime_seconds,
        ],
    )


async def _use_code(connection: AsyncConnection, challenge: str, code: str) -> str | None:
    """The email the code was sent to if it is right, which uses it up. Otherwise a lost guess."""
    cursor = await connection.execute(
        """
        UPDATE sign_in_codes SET guesses_left = guesses_left - 1
        WHERE challenge_hash = %s AND guesses_left > 0 AND expires_at > now()
        RETURNING email, code_hash
        """,
        [hash_token(challenge)],
    )
    row = await cursor.fetchone()
    if row is None:
        return None
    email, code_hash = row
    if not hmac.compare_digest(code_hash, _hash_code(challenge, code)):
        return None
    await connection.execute(
        "DELETE FROM sign_in_codes WHERE challenge_hash = %s", [hash_token(challenge)]
    )
    return str(email)


def _hash_code(challenge: str, code: str) -> bytes:
    """Keyed with the challenge, which is not stored: a code alone is short enough to guess."""
    return hmac.digest(challenge.encode(), code.encode(), "sha256")
