from datetime import date, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, status
from psycopg import AsyncConnection
from psycopg.rows import class_row
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field, StringConstraints

from waypoint_server.sessions import RequireUser
from waypoint_server.users import User, new_id

MAX_DAYS = 60
MAX_TITLE_LENGTH = 100

type Role = Literal["owner", "editor", "viewer"]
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


def trip_routes(postgres: AsyncConnectionPool, require_user: RequireUser) -> APIRouter:
    router = APIRouter(prefix="/api/trips")

    @router.get("")
    async def list_trips(user: Annotated[User, Depends(require_user)]) -> list[Trip]:
        async with postgres.connection() as connection:
            return await _find_trips(connection, user)

    @router.post("", status_code=status.HTTP_201_CREATED)
    async def create_trip(body: NewTrip, user: Annotated[User, Depends(require_user)]) -> Trip:
        trip = Trip(id=new_id(), role="owner", **body.model_dump())
        async with postgres.connection() as connection:
            await _save_trip(connection, trip, user)
        return trip

    return router


async def _find_trips(connection: AsyncConnection, user: User) -> list[Trip]:
    async with connection.cursor(row_factory=class_row(Trip)) as cursor:
        await cursor.execute(
            """
            SELECT id, name, destination, start_date, day_count, role
            FROM trips JOIN members ON members.trip_id = trips.id
            WHERE members.user_id = %s
            ORDER BY start_date, created_at, id
            """,
            [user.id],
        )
        return await cursor.fetchall()


async def _save_trip(connection: AsyncConnection, trip: Trip, creator: User) -> None:
    await connection.execute(
        """
        INSERT INTO trips (id, name, destination, start_date, day_count)
        VALUES (%s, %s, %s, %s, %s)
        """,
        [trip.id, trip.name, trip.destination, trip.start_date, trip.day_count],
    )
    await connection.execute(
        "INSERT INTO members (trip_id, user_id, role) VALUES (%s, %s, %s)",
        [trip.id, creator.id, trip.role],
    )
