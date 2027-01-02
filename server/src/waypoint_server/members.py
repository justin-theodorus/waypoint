from collections.abc import Sequence
from typing import Literal

from psycopg import AsyncConnection
from psycopg.rows import class_row
from pydantic import BaseModel

from waypoint_server.users import NamedUser, User

type Role = Literal["owner", "editor", "viewer"]
# A trip gets its one owner when it is created, and keeps them until it is deleted.
type InvitedRole = Literal["editor", "viewer"]

EDITING_ROLES: tuple[Role, ...] = ("owner", "editor")


class Member(NamedUser):
    role: Role


class MemberName(BaseModel):
    """What other members may know about someone, which is not their email."""

    id: str
    name: str


async def add_member(connection: AsyncConnection, trip_id: str, user: User, role: Role) -> None:
    await connection.execute(
        "INSERT INTO members (trip_id, user_id, role) VALUES (%s, %s, %s)",
        [trip_id, user.id, role],
    )


async def add_member_if_new(
    connection: AsyncConnection, trip_id: str, user: User, role: InvitedRole
) -> None:
    """Add the user, or leave the role that they already have."""
    await connection.execute(
        """
        INSERT INTO members (trip_id, user_id, role) VALUES (%s, %s, %s)
        ON CONFLICT (trip_id, user_id) DO NOTHING
        """,
        [trip_id, user.id, role],
    )


async def find_members(connection: AsyncConnection, trip_id: str) -> list[Member]:
    """The owner first, then everyone else by email."""
    async with connection.cursor(row_factory=class_row(Member)) as cursor:
        await cursor.execute(
            """
            SELECT users.id, users.email, users.display_name, members.role
            FROM members JOIN users ON users.id = members.user_id
            WHERE members.trip_id = %s
            ORDER BY members.role <> 'owner', users.email
            """,
            [trip_id],
        )
        return await cursor.fetchall()


async def find_roles(
    connection: AsyncConnection, trip_ids: Sequence[str]
) -> dict[tuple[str, str], Role]:
    """The role of every member of these trips, by trip and user."""
    cursor = await connection.execute(
        "SELECT trip_id, user_id, role FROM members WHERE trip_id = ANY(%s)", [trip_ids]
    )
    return {(trip_id, user_id): role for trip_id, user_id, role in await cursor.fetchall()}


async def find_member_names(connection: AsyncConnection, trip_id: str) -> list[MemberName]:
    """The owner first, then everyone else by name."""
    members = sorted(
        await find_members(connection, trip_id),
        key=lambda member: (member.role != "owner", member.name_for_others.casefold()),
    )
    return [MemberName(id=member.id, name=member.name_for_others) for member in members]


async def change_role(
    connection: AsyncConnection, trip_id: str, user_id: str, role: InvitedRole
) -> bool:
    """Whether there is such a member. The owner is not one of them."""
    cursor = await connection.execute(
        """
        UPDATE members SET role = %s WHERE trip_id = %s AND user_id = %s AND role <> 'owner'
        """,
        [role, trip_id, user_id],
    )
    return cursor.rowcount > 0


async def remove_member(connection: AsyncConnection, trip_id: str, user_id: str) -> bool:
    """Whether there was such a member. The owner is not one of them."""
    cursor = await connection.execute(
        "DELETE FROM members WHERE trip_id = %s AND user_id = %s AND role <> 'owner'",
        [trip_id, user_id],
    )
    return cursor.rowcount > 0


async def remove_everyone(connection: AsyncConnection, trip_id: str) -> list[str]:
    """Remove the members and the owner, and return their IDs. Lock out the owner before this."""
    cursor = await connection.execute(
        "DELETE FROM members WHERE trip_id = %s RETURNING user_id", [trip_id]
    )
    return [user_id for (user_id,) in await cursor.fetchall()]


async def lock_role(connection: AsyncConnection, trip_id: str, user: User) -> Role | None:
    """The user's role, or None if they are not a member. It stays so until the transaction ends."""
    cursor = await connection.execute(
        "SELECT role FROM members WHERE trip_id = %s AND user_id = %s FOR SHARE",
        [trip_id, user.id],
    )
    row = await cursor.fetchone()
    return None if row is None else row[0]


async def lock_out(connection: AsyncConnection, trip_id: str, user: User) -> None:
    """Wait for what the user is doing on the trip, and hold up the rest until this ends."""
    await connection.execute(
        "SELECT FROM members WHERE trip_id = %s AND user_id = %s FOR UPDATE", [trip_id, user.id]
    )


async def lock_editing_right(connection: AsyncConnection, trip_id: str, user: User) -> bool:
    """Whether the user may change the trip. That stays so until the transaction ends."""
    return await lock_role(connection, trip_id, user) in EDITING_ROLES
