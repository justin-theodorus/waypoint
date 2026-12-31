"""Links that make whoever opens them a member of a trip."""

from datetime import datetime

from psycopg import AsyncConnection
from psycopg.rows import class_row
from pydantic import BaseModel

from waypoint_server.members import InvitedRole, add_member_if_new
from waypoint_server.sessions import hash_token, new_token
from waypoint_server.users import User, new_id


class Invite(BaseModel):
    id: str
    role: InvitedRole
    expires_at: datetime


async def create_invite(
    connection: AsyncConnection, trip_id: str, role: InvitedRole, lifetime_seconds: int
) -> tuple[Invite, str]:
    """A new invite and the token that its link carries, which cannot be read back later."""
    token = new_token()
    await connection.execute("DELETE FROM invites WHERE expires_at <= now()")
    async with connection.cursor(row_factory=class_row(Invite)) as cursor:
        await cursor.execute(
            """
            INSERT INTO invites (id, trip_id, token_hash, role, expires_at)
            VALUES (%s, %s, %s, %s, now() + make_interval(secs => %s))
            RETURNING id, role, expires_at
            """,
            [new_id(), trip_id, hash_token(token), role, lifetime_seconds],
        )
        invite = await cursor.fetchone()
    assert invite is not None
    return invite, token


async def find_invites(connection: AsyncConnection, trip_id: str) -> list[Invite]:
    async with connection.cursor(row_factory=class_row(Invite)) as cursor:
        await cursor.execute(
            """
            SELECT id, role, expires_at FROM invites
            WHERE trip_id = %s AND expires_at > now()
            ORDER BY expires_at, id
            """,
            [trip_id],
        )
        return await cursor.fetchall()


async def revoke_invite(connection: AsyncConnection, trip_id: str, invite_id: str) -> None:
    await connection.execute(
        "DELETE FROM invites WHERE trip_id = %s AND id = %s", [trip_id, invite_id]
    )


async def revoke_all_invites(connection: AsyncConnection, trip_id: str) -> None:
    await connection.execute("DELETE FROM invites WHERE trip_id = %s", [trip_id])


async def accept_invite(connection: AsyncConnection, token: str, user: User) -> str | None:
    """Make the user a member, and return the trip. None if the link does not work."""
    # Locked, so that nobody can join with a link once revoking it has finished.
    cursor = await connection.execute(
        """
        SELECT trip_id, role FROM invites WHERE token_hash = %s AND expires_at > now()
        FOR SHARE
        """,
        [hash_token(token)],
    )
    row = await cursor.fetchone()
    if row is None:
        return None
    trip_id, role = row
    await add_member_if_new(connection, trip_id, user, role)
    return str(trip_id)
