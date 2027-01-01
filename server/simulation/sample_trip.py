"""Make a sample trip with four people, for someone who tries Waypoint (compose.try.yaml).

Usage: python server/simulation/sample_trip.py, with the database in WAYPOINT_DATABASE_URL and
WAYPOINT_LOCAL=1, so that nobody gets sample people in a public database by mistake

It does nothing if one of the people is already there, so it never changes what was done since.
It runs on its own in the image of the server, which has only the server and the core.
"""

import asyncio
import os
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import groupby

from psycopg import AsyncConnection
from waypoint_core import (
    EqualSplit,
    ExactSplit,
    Location,
    Operation,
    OperationId,
    Replica,
    Revision,
    Share,
    StopField,
)
from waypoint_server.history import append_operations, now_ms
from waypoint_server.members import Role, add_member
from waypoint_server.users import User, find_or_create_user, new_id

ROLES: dict[str, Role] = {
    "ada@example.com": "owner",
    "grace@example.com": "editor",
    "mary@example.com": "editor",
    "vera@example.com": "viewer",
}
DAYS_UNTIL_START = 30
# The history shows that it was planned over a while.
PLANNED_FOR_MS = 2 * 24 * 60 * 60 * 1_000
TIME_BETWEEN_CHANGES_MS = 10 * 60 * 1_000


@dataclass(frozen=True)
class SampleStop:
    name: str
    time: str | None = None
    notes: str | None = None
    link: str | None = None
    # Latitude and longitude in millionths of a degree.
    location: Location | None = None


CASTLE = "São Jorge Castle"
DAYS: Sequence[Sequence[SampleStop]] = [
    [
        SampleStop("Lunch at the market", "13:00", location=Location(38_706_940, -9_145_870)),
        SampleStop("Check in at the flat", "15:00", "The host meets us at the door."),
        SampleStop("Sunset at the viewpoint", "20:15", location=Location(38_719_127, -9_132_838)),
    ],
    [
        SampleStop("Belém Tower", "09:30", location=Location(38_691_584, -9_215_977)),
        SampleStop("Jerónimos Monastery", "11:00", location=Location(38_697_857, -9_206_703)),
        SampleStop(
            "Custard tarts",
            "12:30",
            "Best while they are still warm.",
            location=Location(38_697_512, -9_203_228),
        ),
    ],
    [
        SampleStop(
            "Train to Sintra",
            "08:40",
            "From Rossio station, about 40 minutes.",
            location=Location(38_714_200, -9_140_900),
        ),
        SampleStop(
            "Pena Palace",
            "10:30",
            "Bring a jacket, it is windy up there.",
            "https://en.wikipedia.org/wiki/Pena_Palace",
            Location(38_787_590, -9_390_630),
        ),
        SampleStop("Cabo da Roca", "16:00", location=Location(38_780_830, -9_498_890)),
    ],
    [
        SampleStop(CASTLE, "14:00", location=Location(38_713_909, -9_133_476)),
        SampleStop("Farewell dinner in Alfama", "20:00", location=Location(38_711_900, -9_129_600)),
    ],
]
IDEAS = [
    SampleStop("Oceanarium", location=Location(38_763_560, -9_093_760)),
    SampleStop("Beach afternoon in Cascais", location=Location(38_696_900, -9_420_000)),
    SampleStop("Ride tram 28", notes="Early, before it gets full."),
]


class Planning:
    """People who plan a trip together, one change after the other, each on a replica."""

    def __init__(self, people: Sequence[User]) -> None:
        self._replicas = {user.id: Replica(new_id(), user.id) for user in people}
        self._now_ms = now_ms() - PLANNED_FOR_MS
        self.operations: list[Operation] = []

    def change(self, user: User, make: Callable[[Replica, int], Operation]) -> OperationId:
        """Have this person make a change that everyone else gets, and return its ID."""
        operation = make(self._replicas[user.id], self._now_ms)
        for replica in self._replicas.values():
            replica.receive([operation])
        self.operations.append(operation)
        return operation.id

    def pause(self) -> None:
        self._now_ms += TIME_BETWEEN_CHANGES_MS

    def add_stop(
        self, user: User, stop: SampleStop, day: OperationId | None, after: OperationId | None
    ) -> OperationId:
        added = self.change(user, lambda r, now: r.add_stop(day=day, after=after, now_ms=now))
        fields: dict[StopField, str | None] = {
            "name": stop.name,
            "time": stop.time,
            "notes": stop.notes,
            "link": stop.link,
        }
        for field, value in fields.items():
            if value:
                self.set_stop_field(user, added, field, value)
        if location := stop.location:
            self.change(user, lambda r, now: r.set_stop_location(added, location, now_ms=now))
        self.pause()
        return added

    def set_stop_field(self, user: User, stop: OperationId, field: StopField, value: str) -> None:
        self.change(user, lambda r, now: r.set_stop_field(stop, field, value, now_ms=now))

    def vote(self, user: User, stop: OperationId, is_yes: bool) -> None:
        self.change(user, lambda r, now: r.set_vote(stop, is_yes, now_ms=now))


def plan_trip(ada: User, grace: User, mary: User) -> list[Operation]:
    """Everything that they did, each operation after those that it depends on."""
    planning = Planning([ada, grace, mary])
    _plan_days(planning, ada, grace, mary)
    _collect_ideas(planning, ada, grace, mary)
    _share_costs(planning, ada, grace, mary)
    return planning.operations


def _plan_days(planning: Planning, ada: User, grace: User, mary: User) -> None:
    start_date = (date.today() + timedelta(days=DAYS_UNTIL_START)).isoformat()
    planning.change(ada, lambda r, now: r.set_trip_field("name", "Lisbon with friends", now_ms=now))
    planning.change(ada, lambda r, now: r.set_trip_field("destination", "Lisbon", now_ms=now))
    planning.change(ada, lambda r, now: r.set_trip_field("start_date", start_date, now_ms=now))

    def add_day(after: OperationId | None) -> OperationId:
        return planning.change(ada, lambda r, now: r.add_day(after=after, now_ms=now))

    days: list[OperationId] = []
    for _ in DAYS:
        days.append(add_day(days[-1] if days else None))
    planning.pause()

    added: dict[str, OperationId] = {}
    for day, stops, user in zip(days, DAYS, (ada, grace, mary, ada), strict=True):
        last_stop = None
        for stop in stops:
            last_stop = planning.add_stop(user, stop, day, last_stop)
            added[stop.name] = last_stop

    # For the history: a value that was replaced, and a stop that can be restored.
    castle = added[CASTLE]
    planning.set_stop_field(grace, castle, "time", "10:00")
    planning.pause()
    bus_tour = planning.add_stop(mary, SampleStop("Bus tour", "14:00"), days[-1], castle)
    planning.change(ada, lambda r, now: r.delete_stop(bus_tour, now_ms=now))
    planning.pause()


def _collect_ideas(planning: Planning, ada: User, grace: User, mary: User) -> None:
    oceanarium, beach, tram = [
        planning.add_stop(user, stop, None, None)
        for user, stop in zip((grace, mary, ada), IDEAS, strict=True)
    ]
    for user, stop, is_yes in [
        (ada, oceanarium, True),
        (grace, oceanarium, True),
        (mary, oceanarium, True),
        (ada, beach, False),
        (mary, beach, True),
        (grace, tram, True),
    ]:
        planning.vote(user, stop, is_yes)
        planning.pause()


def _share_costs(planning: Planning, ada: User, grace: User, mary: User) -> None:
    def add_traveller(name: str, member: User | None) -> OperationId:
        traveller = planning.change(ada, lambda r, now: r.add_traveller(name, now_ms=now))
        if member:
            planning.change(
                ada, lambda r, now: r.set_traveller_member(traveller, member.id, now_ms=now)
            )
        return traveller

    def add_expense(user: User, revision: Revision) -> None:
        planning.change(user, lambda r, now: r.add_expense(revision, now_ms=now))
        planning.pause()

    by_ada, by_grace, by_mary = (
        add_traveller(name, member)
        for name, member in (("Ada", ada), ("Grace", grace), ("Mary", mary))
    )
    # A child, who is not a user.
    max_ = add_traveller("Max", None)
    planning.pause()

    everyone = EqualSplit((by_ada, by_grace, by_mary, max_))
    add_expense(ada, Revision("Flat for three nights", 48_000, "EUR", by_ada, everyone))
    add_expense(grace, Revision("Tickets for Pena Palace", 7_000, "EUR", by_grace, everyone))
    shares = (Share(by_grace, 1_200), Share(by_mary, 1_850))
    add_expense(mary, Revision("Airport parking", 3_050, "GBP", by_mary, ExactSplit(shares)))
    add_expense(grace, Revision("", 5_000, "EUR", by_grace, EqualSplit((by_ada,))))


async def make_sample_trip(connection: AsyncConnection) -> bool:
    """Whether it was made now. Everything is stored together or not at all."""
    async with connection.transaction():
        # Two that run at the same time wait for each other.
        await connection.execute("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE")
        cursor = await connection.execute(
            "SELECT 1 FROM users WHERE email = ANY(%s) LIMIT 1", [list(ROLES)]
        )
        if await cursor.fetchone():
            return False

        trip_id = new_id()
        await connection.execute("INSERT INTO trips (id) VALUES (%s)", [trip_id])
        people = {}
        for email, role in ROLES.items():
            user = await find_or_create_user(connection, email)
            await add_member(connection, trip_id, user, role)
            people[user.id] = user

        ada, grace, mary, _ = people.values()
        for author_id, operations in groupby(plan_trip(ada, grace, mary), lambda each: each.author):
            appended = await append_operations(
                connection, trip_id, people[author_id], list(operations)
            )
            if appended.refusal:
                raise appended.refusal
    return True


async def main() -> None:
    if os.environ.get("WAYPOINT_LOCAL") != "1":
        sys.exit("the sample trip is only for a local setup, with WAYPOINT_LOCAL=1")
    url = os.environ["WAYPOINT_DATABASE_URL"]
    async with await AsyncConnection.connect(url) as connection:
        is_new = await make_sample_trip(connection)
    print("made the sample trip" if is_new else "the sample people are there already")
    print(f"sign in as one of {', '.join(ROLES)}")


if __name__ == "__main__":
    asyncio.run(main())
