"""Users, sessions and trips for a run, made in the database because sign-in codes are limited."""

import asyncio
from datetime import date
from uuid import uuid4

import httpx
from psycopg import AsyncConnection
from waypoint_server.members import add_member
from waypoint_server.sessions import create_session
from waypoint_server.users import User, find_or_create_user, new_id

from .editor import Seat

SESSION_SECONDS = 24 * 60 * 60
CREATE_TIMEOUT_SECONDS = 30
NEW_TRIP = {
    "name": "Lisbon with friends",
    "destination": "Lisbon",
    "start_date": date(2027, 5, 1).isoformat(),
    "day_count": 14,
}


class Trips:
    def __init__(self, url: str, database_url: str) -> None:
        self._url = url
        self._database_url = database_url
        self._users: list[tuple[User, str]] = []

    def create(self, trips: int, editors_per_trip: int) -> list[list[Seat]]:
        """New trips, each with an owner and editors who are on no other of them."""
        return asyncio.run(self._create(trips, editors_per_trip))

    def stored(self, replica_ids: list[str]) -> dict[str, int]:
        """The last sequence number in Postgres of each of these replicas."""
        return asyncio.run(self._stored(replica_ids))

    async def _create(self, trips: int, editors_per_trip: int) -> list[list[Seat]]:
        seats = []
        async with (
            await AsyncConnection.connect(self._database_url, autocommit=True) as database,
            httpx.AsyncClient(
                base_url=self._url, timeout=CREATE_TIMEOUT_SECONDS, trust_env=False
            ) as client,
        ):
            while len(self._users) < trips * editors_per_trip:
                user = await find_or_create_user(database, f"{uuid4().hex}@example.com")
                session = await create_session(database, user, SESSION_SECONDS)
                self._users.append((user, session))
            for trip in range(trips):
                group = self._users[trip * editors_per_trip :][:editors_per_trip]
                [(_, owners_session), *others] = group
                response = await client.post(
                    "/api/trips",
                    json=NEW_TRIP,
                    headers={"Cookie": f"waypoint_session={owners_session}"},
                )
                response.raise_for_status()
                trip_id = response.json()["id"]
                for user, _ in others:
                    await add_member(database, trip_id, user, "editor")
                seats.append([Seat(trip_id, user.id, each, new_id()) for user, each in group])
        return seats

    async def _stored(self, replica_ids: list[str]) -> dict[str, int]:
        async with await AsyncConnection.connect(self._database_url) as database:
            cursor = await database.execute(
                "SELECT replica_id, last_seq FROM replicas WHERE replica_id = ANY(%s)",
                [replica_ids],
            )
            return dict(await cursor.fetchall())
