"""Trips for a run, and what is stored of them."""

import asyncio

from psycopg import AsyncConnection
from waypoint_server.users import new_id

from ..simulation.member import SignedInUser
from ..simulation.trips import create_shared_trip, create_signed_in_users
from .editor import Seat

DAYS = 14


class Trips:
    def __init__(self, url: str, database_url: str) -> None:
        self._url = url
        self._database_url = database_url
        self._users: list[SignedInUser] = []

    def create(self, trips: int, editors_per_trip: int) -> list[list[Seat]]:
        """New trips, each with an owner and editors who are on no other of them."""
        return asyncio.run(self._create(trips, editors_per_trip))

    def stored(self, replica_ids: list[str]) -> dict[str, int]:
        """The last sequence number in Postgres of each of these replicas."""
        return asyncio.run(self._stored(replica_ids))

    async def _create(self, trips: int, editors_per_trip: int) -> list[list[Seat]]:
        seats = []
        async with await AsyncConnection.connect(self._database_url, autocommit=True) as database:
            lacking = trips * editors_per_trip - len(self._users)
            self._users += await create_signed_in_users(database, lacking)
            for trip in range(trips):
                group = self._users[trip * editors_per_trip :][:editors_per_trip]
                shared = await create_shared_trip(self._url, database, group, days=DAYS)
                seats.append([Seat(shared.id, each.id, each.session, new_id()) for each in group])
        return seats

    async def _stored(self, replica_ids: list[str]) -> dict[str, int]:
        async with await AsyncConnection.connect(self._database_url) as database:
            cursor = await database.execute(
                "SELECT replica_id, last_seq FROM replicas WHERE replica_id = ANY(%s)",
                [replica_ids],
            )
            return dict(await cursor.fetchall())
