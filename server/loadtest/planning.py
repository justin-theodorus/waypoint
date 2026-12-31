"""What a group does to a trip while planning it, in a realistic mix."""

from collections.abc import Sequence
from random import Random

from waypoint_core import EqualSplit, Operation, OperationId, Replica, Revision, StopField

# How often each kind of change is made, in percent. The benchmark of the board has the same mix,
# but no expenses.
MIX = {
    "change a detail": 43,
    "move a stop": 24,
    "vote on a stop": 12,
    "add a stop and name it": 11,
    "delete a stop": 5,
    "add or correct an expense": 5,
}
MAX_STOPS_PER_TRIP = 300
TRAVELLERS = 4
YES_SHARE = 0.7
CORRECTION_SHARE = 0.3
DETAILS: tuple[StopField, ...] = ("name", "time", "notes", "link")


class Planner:
    """Makes the changes of one or more replicas that hear of each other's at once."""

    def __init__(self, replicas: Sequence[Replica], max_stops: int, random: Random) -> None:
        self._replicas = replicas
        self._random = random
        # Beyond this, stops are only changed, moved and deleted.
        self._max_stops = max_stops
        self._days = [day.id for day in replicas[0].trip().days]
        # Where each stop is that is not deleted.
        self._stops: dict[OperationId, OperationId] = {}
        self._unnamed: OperationId | None = None
        self._travellers: list[OperationId] = []
        self._expenses: list[OperationId] = []

    def change(self, author: Replica, now_ms: int) -> Operation:
        """The next change to the trip, made by this replica."""
        operation = self._change(author, now_ms)
        for replica in self._replicas:
            if replica is not author:
                replica.receive([operation])
        return operation

    def _change(self, author: Replica, now_ms: int) -> Operation:
        if self._unnamed:
            stop, self._unnamed = self._unnamed, None
            return author.set_stop_field(stop, "name", self._detail("name"), now_ms=now_ms)
        [kind] = self._random.choices(list(MIX), list(MIX.values()))
        if kind == "add or correct an expense":
            return self._change_expenses(author, now_ms)
        may_add = len(self._stops) < self._max_stops
        if not self._stops or (kind == "add a stop and name it" and may_add):
            return self._add_stop(author, now_ms)
        stop = self._random.choice(list(self._stops))
        match kind:
            case "move a stop":
                day = self._random.choice(self._days)
                after = self._neighbour(day, stop)
                self._stops[stop] = day
                return author.move_stop(stop, day=day, after=after, now_ms=now_ms)
            case "vote on a stop":
                return author.set_vote(stop, self._random.random() < YES_SHARE, now_ms=now_ms)
            case "delete a stop":
                del self._stops[stop]
                return author.delete_stop(stop, now_ms=now_ms)
            case _:
                field = self._random.choice(DETAILS)
                return author.set_stop_field(stop, field, self._detail(field), now_ms=now_ms)

    def _add_stop(self, author: Replica, now_ms: int) -> Operation:
        day = self._random.choice(self._days)
        operation = author.add_stop(day=day, after=self._neighbour(day), now_ms=now_ms)
        self._stops[operation.id] = day
        self._unnamed = operation.id
        return operation

    def _neighbour(self, day: OperationId, moved: OperationId | None = None) -> OperationId | None:
        """A stop to follow on that day, or None to be the first."""
        neighbours = [stop for stop, on in self._stops.items() if on == day and stop != moved]
        return self._random.choice(neighbours) if neighbours else None

    def _change_expenses(self, author: Replica, now_ms: int) -> Operation:
        if len(self._travellers) < TRAVELLERS:
            operation = author.add_traveller(f"Traveller {len(self._travellers)}", now_ms=now_ms)
            self._travellers.append(operation.id)
            return operation
        revision = Revision(
            description=f"Dinner number {self._random.randrange(1000)}",
            amount=self._random.randrange(100, 20_000),
            currency="EUR",
            payer=self._random.choice(self._travellers),
            split=EqualSplit(tuple(self._travellers)),
        )
        if self._expenses and self._random.random() < CORRECTION_SHARE:
            expense = self._random.choice(self._expenses)
            return author.correct_expense(expense, revision, now_ms=now_ms)
        operation = author.add_expense(revision, now_ms=now_ms)
        self._expenses.append(operation.id)
        return operation

    def _detail(self, field: StopField) -> str:
        number = self._random.randrange(1000)
        match field:
            case "name":
                return f"Place number {number}"
            case "time":
                return f"{number % 24:02}:{number % 60:02}"
            case "link":
                return f"https://example.com/places/{number}"
            case "notes":
                return f"Ask at the counter for ticket {number}. " * (1 + number % 5)
