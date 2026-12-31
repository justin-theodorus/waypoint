"""Trips for simulated members, with users who never have to sign in."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import httpx
from psycopg import AsyncConnection
from waypoint_server.members import add_member
from waypoint_server.sessions import SESSION_COOKIE, create_session
from waypoint_server.users import User, find_or_create_user, new_id

from .member import SignedInUser

SESSION_LIFETIME_SECONDS = 24 * 60 * 60
CREATE_TIMEOUT_SECONDS = 30
TRIP: dict[str, Any] = {
    "name": "Lisbon with friends",
    "destination": "Lisbon",
    "start_date": "2027-05-01",
    "day_count": 3,
}


@dataclass(frozen=True)
class SharedTrip:
    id: str
    # The owner first, then editors.
    users: Sequence[SignedInUser]


async def create_shared_trip(url: str, database_url: str, member_count: int) -> SharedTrip:
    """Create a trip through the server at this address, and its members in its database."""
    async with await AsyncConnection.connect(database_url) as connection:
        users: list[User] = []
        signed_in: list[SignedInUser] = []
        for _ in range(member_count):
            user = await find_or_create_user(connection, f"{new_id()}@example.com")
            session = await create_session(connection, user, SESSION_LIFETIME_SECONDS)
            users.append(user)
            signed_in.append(SignedInUser(user.id, session))
        # The server has to find the owner.
        await connection.commit()
        trip_id = await _create_trip(url, signed_in[0])
        for user in users[1:]:
            await add_member(connection, trip_id, user, "editor")
    return SharedTrip(trip_id, signed_in)


async def _create_trip(url: str, owner: SignedInUser) -> str:
    async with httpx.AsyncClient(
        base_url=url,
        cookies={SESSION_COOKIE: owner.session},
        timeout=CREATE_TIMEOUT_SECONDS,
        trust_env=False,
    ) as client:
        response = await client.post("/api/trips", json=TRIP)
        response.raise_for_status()
        return str(response.json()["id"])
