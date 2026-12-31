"""Random changes to a trip, of the kinds that people make."""

from collections.abc import Callable, Sequence
from random import Random

from waypoint_core import (
    EqualSplit,
    Location,
    Operation,
    OperationId,
    Replica,
    Revision,
    Stop,
    StopField,
    Trip,
    TripField,
)

# Few enough that members often change the same thing, and that reading the trip stays quick.
MAX_DAYS = 10
MAX_STOPS = 60
MAX_TRAVELLERS = 6
MAX_EXPENSES = 20
# How often a change to a detail of a stop clears it.
CLEARED_SHARE = 0.1

type _Kind = Callable[[Trip, Replica, int], Operation | None]
"""Makes one kind of change, or none if the trip has nothing to make it to."""


class RandomChanges:
    """What one person does to a trip. Use it as the change of Member.edit."""

    def __init__(self, rng: Random) -> None:
        self._rng = rng
        self._deleted_stops: list[OperationId] = []
        self._deleted_days: list[OperationId] = []
        self._weights: dict[_Kind, int] = {
            self._add_stop: 6,
            self._move_stop: 6,
            self._set_stop_field: 6,
            self._set_stop_location: 1,
            self._vote: 3,
            self._delete_stop: 2,
            self._restore_stop: 1,
            self._add_day: 1,
            self._move_day: 1,
            self._delete_day: 1,
            self._restore_day: 1,
            self._set_trip_field: 1,
            self._add_traveller: 1,
            self._add_expense: 1,
            self._correct_expense: 1,
        }

    def __call__(self, replica: Replica, now_ms: int) -> Operation:
        trip = replica.trip()
        kinds, weights = list(self._weights), list(self._weights.values())
        while True:
            [kind] = self._rng.choices(kinds, weights)
            if operation := kind(trip, replica, now_ms):
                return operation

    def _add_stop(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if len(_stops(trip)) >= MAX_STOPS:
            return None
        day, after = self._pick_place(trip)
        return replica.add_stop(day=day, after=after, now_ms=now_ms)

    def _move_stop(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not (stops := _stops(trip)):
            return None
        stop = self._rng.choice(stops).id
        day, after = self._pick_place(trip)
        # One that is put after itself goes first instead.
        after = None if after == stop else after
        return replica.move_stop(stop, day=day, after=after, now_ms=now_ms)

    def _set_stop_field(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not (stops := _stops(trip)):
            return None
        values: dict[StopField, str] = {
            "name": self._text("Stop"),
            "notes": self._text("Notes"),
            "time": f"{self._rng.randrange(24):02}:{self._rng.randrange(60):02}",
            "link": f"https://example.com/{self._rng.randrange(1_000_000)}",
        }
        field = self._rng.choice(list(values))
        value = None if self._rng.random() < CLEARED_SHARE else values[field]
        return replica.set_stop_field(self._rng.choice(stops).id, field, value, now_ms=now_ms)

    def _set_stop_location(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not (stops := _stops(trip)):
            return None
        latitude = self._rng.randint(-90_000_000, 90_000_000)
        location = Location(latitude, self._rng.randint(-180_000_000, 180_000_000))
        return replica.set_stop_location(self._rng.choice(stops).id, location, now_ms=now_ms)

    def _vote(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not (stops := _stops(trip)):
            return None
        vote = self._rng.choice([True, False, None])
        return replica.set_vote(self._rng.choice(stops).id, vote, now_ms=now_ms)

    def _delete_stop(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not (stops := _stops(trip)):
            return None
        stop = self._rng.choice(stops).id
        self._deleted_stops.append(stop)
        return replica.delete_stop(stop, now_ms=now_ms)

    def _restore_stop(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        shown = {stop.id for stop in _stops(trip)}
        stop = self._take_deleted(self._deleted_stops, shown)
        if stop is None or len(shown) >= MAX_STOPS:
            return None
        return replica.restore_stop(stop, now_ms=now_ms)

    def _add_day(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if len(trip.days) >= MAX_DAYS:
            return None
        after = self._rng.choice([None, *(day.id for day in trip.days)])
        return replica.add_day(after=after, now_ms=now_ms)

    def _move_day(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if len(trip.days) < 2:
            return None
        day, after = self._rng.sample([day.id for day in trip.days], 2)
        return replica.move_day(day, after=after, now_ms=now_ms)

    def _delete_day(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if len(trip.days) < 2:
            return None
        day = self._rng.choice(trip.days).id
        self._deleted_days.append(day)
        return replica.delete_day(day, now_ms=now_ms)

    def _restore_day(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        day = self._take_deleted(self._deleted_days, {day.id for day in trip.days})
        if day is None or len(trip.days) >= MAX_DAYS:
            return None
        return replica.restore_day(day, now_ms=now_ms)

    def _set_trip_field(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        values: dict[TripField, str] = {
            "name": self._text("Trip"),
            "destination": self._text("City"),
            "start_date": f"2027-05-{self._rng.randint(1, 31):02}",
        }
        field = self._rng.choice(list(values))
        return replica.set_trip_field(field, values[field], now_ms=now_ms)

    def _add_traveller(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if len(trip.travellers) >= MAX_TRAVELLERS:
            return None
        return replica.add_traveller(self._text("Traveller"), now_ms=now_ms)

    def _add_expense(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not trip.travellers or len(trip.expenses) >= MAX_EXPENSES:
            return None
        return replica.add_expense(self._revision(trip), now_ms=now_ms)

    def _correct_expense(self, trip: Trip, replica: Replica, now_ms: int) -> Operation | None:
        if not trip.expenses or not trip.travellers:
            return None
        expense = self._rng.choice(trip.expenses).id
        return replica.correct_expense(expense, self._revision(trip), now_ms=now_ms)

    def _revision(self, trip: Trip) -> Revision:
        travellers = [each.id for each in trip.travellers]
        split_between = self._rng.sample(travellers, self._rng.randint(1, len(travellers)))
        return Revision(
            description=self._text("Expense"),
            amount=self._rng.randint(1, 20_000),
            currency=self._rng.choice(["EUR", "JPY"]),
            payer=self._rng.choice(travellers),
            split=EqualSplit(tuple(split_between)),
        )

    def _pick_place(self, trip: Trip) -> tuple[OperationId | None, OperationId | None]:
        """A day, or None for Ideas, and a stop there to follow, or None to go first."""
        places: list[tuple[OperationId | None, Sequence[Stop]]] = [
            (None, trip.ideas),
            *((day.id, day.stops) for day in trip.days),
        ]
        day, stops = self._rng.choice(places)
        return day, self._rng.choice([None, *(stop.id for stop in stops)])

    def _take_deleted(
        self, deleted: list[OperationId], shown: set[OperationId]
    ) -> OperationId | None:
        """One that this person deleted, unless someone else has restored it."""
        if not deleted:
            return None
        picked = deleted.pop(self._rng.randrange(len(deleted)))
        return None if picked in shown else picked

    def _text(self, kind: str) -> str:
        return f"{kind} {self._rng.randrange(1_000_000)}"


def _stops(trip: Trip) -> list[Stop]:
    return [*trip.ideas, *(stop for day in trip.days for stop in day.stops)]
