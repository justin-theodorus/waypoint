from typing import Literal

from psycopg import AsyncConnection

from waypoint_server.users import User

type Role = Literal["owner", "editor", "viewer"]

EDITING_ROLES: tuple[Role, ...] = ("owner", "editor")


async def add_member(connection: AsyncConnection, trip_id: str, user: User, role: Role) -> None:
    await connection.execute(
        "INSERT INTO members (trip_id, user_id, role) VALUES (%s, %s, %s)",
        [trip_id, user.id, role],
    )


async def is_member(connection: AsyncConnection, trip_id: str, user: User) -> bool:
    cursor = await connection.execute(
        "SELECT FROM members WHERE trip_id = %s AND user_id = %s", [trip_id, user.id]
    )
    return await cursor.fetchone() is not None


async def lock_editing_right(connection: AsyncConnection, trip_id: str, user: User) -> bool:
    """Whether the user may change the trip. That stays so until the transaction ends."""
    cursor = await connection.execute(
        """
        SELECT FROM members WHERE trip_id = %s AND user_id = %s AND role = ANY(%s)
        FOR SHARE
        """,
        [trip_id, user.id, list(EDITING_ROLES)],
    )
    return await cursor.fetchone() is not None
