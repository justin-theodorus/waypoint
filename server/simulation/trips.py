"""Users and trips for simulated members, made in the database because sign-in codes are limited."""

from collections.abc import Sequence
from dataclasses import dataclass

import httpx
from psycopg import AsyncConnection
from waypoint_server.members import add_member
from waypoint_server.sessions import SESSION_COOKIE, create_session
from waypoint_server.users import User, find_or_create_user, new_id

from .member import SignedInUser

SESSION_LIFETIME_SECONDS = 24 * 60 * 60
CREATE_TIMEOUT_SECONDS = 30
DEFAULT_DAYS = 3


@dataclass(frozen=True)
class SharedTrip:
    id: str
    # The owner first, then editors.
    users: Sequence[SignedInUser]


async def create_signed_in_users(database: AsyncConnection, count: int) -> list[SignedInUser]:
    signed_in = []
    for _ in range(count):
        user = await find_or_create_user(database, f"{new_id()}@example.com")
        session = await create_session(database, user, SESSION_LIFETIME_SECONDS)
        signed_in.append(SignedInUser(user.id, user.email, session))
    return signed_in


async def create_shared_trip(
    url: str, database: AsyncConnection, users: Sequence[SignedInUser], days: int = DEFAULT_DAYS
) -> SharedTrip:
    """Have the first of these users create a trip on the server, and add the others as editors.

    The connection must commit by itself, because the server has to find the users.
    """
    [owner, *editors] = users
    async with httpx.AsyncClient(
        base_url=url,
        cookies={SESSION_COOKIE: owner.session},
        timeout=CREATE_TIMEOUT_SECONDS,
        trust_env=False,
    ) as client:
        response = await client.post(
            "/api/trips",
            json={
                "name": "Lisbon with friends",
                "destination": "Lisbon",
                "start_date": "2027-05-01",
                "day_count": days,
            },
        )
        response.raise_for_status()
        trip_id = str(response.json()["id"])
    for editor in editors:
        await add_member(database, trip_id, User(id=editor.id, email=editor.email), "editor")
    return SharedTrip(trip_id, users)
