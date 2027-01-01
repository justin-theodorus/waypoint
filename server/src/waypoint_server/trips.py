import asyncio
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, status
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field, StringConstraints
from waypoint_core import Operation, OperationId, Replica

from waypoint_server.history import append_operations, now_ms
from waypoint_server.members import Role, add_member
from waypoint_server.rate_limit import RateLimit, UserLimits
from waypoint_server.sessions import RequireUser
from waypoint_server.snapshots import CatchUp, load_replica, read_catch_up
from waypoint_server.users import User, new_id

MAX_DAYS = 60
MAX_TITLE_LENGTH = 100
# The load test has one user create up to about 60 trips in a row.
NEW_TRIPS = RateLimit("trips", 100, 60 * 60, "You have created many trips.")

type Title = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=MAX_TITLE_LENGTH,
        # One line, and Postgres cannot store NUL.
        pattern=r"^[^\x00-\x1f\x7f]+$",
    ),
]


class NewTrip(BaseModel):
    name: Title
    destination: Title
    # Early enough that every day of the longest trip has a date.
    start_date: Annotated[date, Field(le=date.max - timedelta(days=MAX_DAYS))]
    day_count: Annotated[int, Field(ge=1, le=MAX_DAYS)]


class Trip(BaseModel):
    id: str
    name: str
    destination: str
    start_date: date
    day_count: int
    role: Role


def trip_routes(
    postgres: AsyncConnectionPool, require_user: RequireUser, limits: UserLimits
) -> APIRouter:
    router = APIRouter(prefix="/api/trips")

    @router.get("")
    async def list_trips(user: Annotated[User, Depends(require_user)]) -> list[Trip]:
        async with postgres.connection() as connection:
            found = await _find_trips(connection, user)
        # In a thread, because reading a long history takes a while.
        return await asyncio.to_thread(_read_trips, found)

    @router.post("", status_code=status.HTTP_201_CREATED)
    async def create_trip(body: NewTrip, user: Annotated[User, Depends(require_user)]) -> Trip:
        await limits.spend(NEW_TRIPS, user)
        trip = Trip(id=new_id(), role="owner", **body.model_dump())
        async with postgres.connection() as connection:
            await _save_trip(connection, trip, user)
        return trip

    return router


async def _find_trips(connection: AsyncConnection, user: User) -> list[tuple[str, Role, CatchUp]]:
    """Every trip of the user, with their role on it and what a new replica would get."""
    cursor = await connection.execute(
        """
        SELECT trips.id, members.role
        FROM members JOIN trips ON trips.id = members.trip_id
        WHERE members.user_id = %s
        ORDER BY trips.created_at, trips.id
        """,
        [user.id],
    )
    return [
        (trip_id, role, await read_catch_up(connection, trip_id, {}))
        for trip_id, role in await cursor.fetchall()
    ]


def _read_trips(found: Sequence[tuple[str, Role, CatchUp]]) -> list[Trip]:
    return sorted((_read_trip(*each) for each in found), key=lambda trip: trip.start_date)


def _read_trip(trip_id: str, role: Role, catch_up: CatchUp) -> Trip:
    trip = load_replica(catch_up).trip()
    return Trip.model_validate(
        {
            "id": trip_id,
            "name": trip.name,
            "destination": trip.destination,
            "start_date": trip.start_date,
            "day_count": len(trip.days),
            "role": role,
        }
    )


async def _save_trip(connection: AsyncConnection, trip: Trip, creator: User) -> None:
    await connection.execute("INSERT INTO trips (id) VALUES (%s)", [trip.id])
    await add_member(connection, trip.id, creator, trip.role)
    appended = await append_operations(
        connection, trip.id, creator, _first_operations(trip, creator)
    )
    if appended.refusal:
        raise appended.refusal


def _first_operations(trip: Trip, creator: User) -> list[Operation]:
    """What a new trip says, as made by a replica that nobody uses again."""
    replica = Replica(new_id(), creator.id)
    created_ms = now_ms()
    replica.set_trip_field("name", trip.name, now_ms=created_ms)
    replica.set_trip_field("destination", trip.destination, now_ms=created_ms)
    replica.set_trip_field("start_date", trip.start_date.isoformat(), now_ms=created_ms)
    last_day: OperationId | None = None
    for _ in range(trip.day_count):
        last_day = replica.add_day(after=last_day, now_ms=created_ms).id
    return replica.missing_from({})
