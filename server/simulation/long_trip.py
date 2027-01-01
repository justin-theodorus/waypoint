"""Give a trip a long history, for tests and measurements of trips near their limit (ADR 0034).

Usage: python server/simulation/long_trip.py <trip ID> <email> <operations> [planned | added], with
the database in WAYPOINT_DATABASE_URL. The trip then has this many operations and a snapshot.
"""

import asyncio
import os
import sys
from collections.abc import Callable
from random import Random

from psycopg import AsyncConnection
from waypoint_core import OperationId, Replica
from waypoint_server.history import append_operations, count_operations, now_ms
from waypoint_server.snapshots import build_snapshot, load_replica, read_catch_up
from waypoint_server.users import User, find_or_create_user, new_id

PLANNED_STOPS = 300
MOVED_SHARE = 0.3
VOTED_SHARE = 0.15


def plan(replica: Replica, count: int) -> None:
    """What a group does: a few hundred stops, which are then changed again and again."""
    random = Random(count)
    days = [day.id for day in replica.trip().days]
    stops = []
    for number in range(count):
        if number < 2 * PLANNED_STOPS:
            if number % 2 == 0:
                stops.append(replica.add_stop(day=random.choice(days), after=None, now_ms=now_ms()))
            else:
                replica.set_stop_field(stops[-1].id, "name", f"Place {number}", now_ms=now_ms())
            continue
        stop, kind = random.choice(stops).id, random.random()
        if kind < MOVED_SHARE:
            replica.move_stop(stop, day=random.choice(days), after=None, now_ms=now_ms())
        elif kind < MOVED_SHARE + VOTED_SHARE:
            replica.set_vote(stop, random.random() < 0.5, now_ms=now_ms())
        else:
            replica.set_stop_field(stop, "notes", f"Ask for ticket {number}. " * 3, now_ms=now_ms())


def add_only(replica: Replica, count: int) -> None:
    """What only a changed app does: nothing but stops, far more than the board allows."""
    days = [day.id for day in replica.trip().days]
    last: dict[OperationId, OperationId | None] = dict.fromkeys(days)
    for number in range(count):
        day = days[number % len(days)]
        last[day] = replica.add_stop(day=day, after=last[day], now_ms=now_ms()).id


KINDS: dict[str, Callable[[Replica, int], None]] = {"planned": plan, "added": add_only}


async def lengthen(
    database: AsyncConnection, trip_id: str, user: User, total: int, kind: str = "planned"
) -> None:
    """Have this member change the trip until it has so many operations."""
    stored = await read_catch_up(database, trip_id, {})
    replica = Replica(new_id(), user.id, load_replica(stored).snapshot())
    before = replica.version_vector()
    KINDS[kind](replica, total - count_operations(before))
    appended = await append_operations(database, trip_id, user, replica.missing_from(before))
    if appended.refusal:
        raise appended.refusal
    await build_snapshot(database, trip_id)


async def main(trip_id: str, email: str, total: str, kind: str = "planned") -> None:
    url = os.environ["WAYPOINT_DATABASE_URL"]
    async with await AsyncConnection.connect(url) as database:
        user = await find_or_create_user(database, email)
        await lengthen(database, trip_id, user, int(total), kind)


if __name__ == "__main__":
    asyncio.run(main(*sys.argv[1:]))
