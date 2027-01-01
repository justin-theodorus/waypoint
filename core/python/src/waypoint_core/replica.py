from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import date, timedelta

from waypoint_core.balances import Balance, balances
from waypoint_core.fugue import FugueList
from waypoint_core.ids import is_hex_id
from waypoint_core.operations import (
    MAX_CLOCK_LEAD_MS,
    AddDay,
    AddExpense,
    AddStop,
    AddTraveller,
    Change,
    CorrectExpense,
    DeleteDay,
    DeleteExpense,
    DeleteStop,
    DeleteTraveller,
    Location,
    MoveDay,
    MoveStop,
    Operation,
    OperationId,
    Place,
    RestoreDay,
    RestoreExpense,
    RestoreStop,
    RestoreTraveller,
    Revision,
    SetStopField,
    SetStopLocation,
    SetTravellerMember,
    SetTravellerName,
    SetTripField,
    SetVote,
    Snapshot,
    StopField,
    Timestamp,
    TripField,
)
from waypoint_core.registers import Registers


@dataclass(frozen=True, slots=True)
class Stop:
    """A stop that is on the trip. A detail is None until someone sets it, and once cleared.

    Votes are the IDs of the users who voted that way, in order. A user is in at most one of them.
    """

    id: OperationId
    name: str | None
    time: str | None
    notes: str | None
    link: str | None
    location: Location | None
    yes_votes: tuple[str, ...]
    no_votes: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Day:
    """A day with its stops in order.

    Its date is None until the trip has a start date, and past the last one a calendar can write.
    A deleted day has none either.
    """

    id: OperationId
    date: str | None
    stops: tuple[Stop, ...]


@dataclass(frozen=True, slots=True)
class Traveller:
    """A traveller, and the ID of the user they are linked to as a member, if any."""

    id: OperationId
    name: str
    member: str | None


@dataclass(frozen=True, slots=True)
class Expense:
    """An expense that is on the trip, with the only revision that counts."""

    id: OperationId
    revision: Revision


@dataclass(frozen=True, slots=True)
class Trip:
    """What a trip says now, with its days in order. A field is None until someone sets it.

    Ideas end with the stops of deleted days, in the order those days had before any moves.

    Travellers and expenses are in the order they were added. Removed travellers are only those who
    are still part of an expense, and so of the balances.
    """

    name: str | None
    start_date: str | None
    destination: str | None
    days: tuple[Day, ...]
    ideas: tuple[Stop, ...]
    travellers: tuple[Traveller, ...] = ()
    removed_travellers: tuple[Traveller, ...] = ()
    expenses: tuple[Expense, ...] = ()
    balances: tuple[Balance, ...] = ()


@dataclass(frozen=True, slots=True)
class Deleted:
    """What is not on the trip now, each with what restoring it would bring back.

    The stops of deleted days are in Ideas meanwhile. Days are in the order of the trip, stops by
    ID, and travellers and expenses in the order they were added.
    """

    days: tuple[Day, ...] = ()
    stops: tuple[Stop, ...] = ()
    travellers: tuple[Traveller, ...] = ()
    expenses: tuple[Expense, ...] = ()


@dataclass(frozen=True, slots=True)
class _StopPosition:
    """The day that a stop was put in, or None for Ideas, and its place in the order."""

    day: OperationId | None
    place_id: OperationId


_EMPTY_SNAPSHOT = Snapshot({}, Timestamp(0, 0), ())


class Replica:
    """One replica's copy of one trip.

    Sequence numbers and version vectors belong to the trip, so a replica that holds several trips
    counts from 1 in each. To reopen a saved replica, start from its snapshot, if it has one, and
    receive its saved operations before making a change. Otherwise the change would reuse a sequence
    number.
    """

    def __init__(self, replica_id: str, author: str, snapshot: Snapshot = _EMPTY_SNAPSHOT) -> None:
        if not is_hex_id(replica_id) or not is_hex_id(author):
            raise ValueError("replica_id and author must be lowercase hexadecimal")
        self._replica_id = replica_id
        self._author = author
        self._latest = snapshot.latest_timestamp
        self._snapshot_vector = dict(snapshot.version_vector)
        self._snapshot_operations = snapshot.operations
        self._vector = dict(snapshot.version_vector)
        # Those after the snapshot, in the order they were applied, so nothing comes before an
        # operation it depends on.
        self._applied: list[Operation] = []
        # Held operations, under the first missing operation that each one waits for.
        self._held: dict[OperationId, dict[OperationId, Operation]] = {}
        self._fields = Registers[TripField, str]()
        self._day_places = FugueList()
        # Which place each day is in. The other places in the list are empty.
        self._day_positions = Registers[OperationId, OperationId]()
        self._day_deletions = Registers[OperationId, bool]()
        # The stop places of each day, and of Ideas under None.
        self._stop_places = defaultdict[OperationId | None, FugueList](FugueList)
        # Which of those lists each stop place is in.
        self._list_of_place: dict[OperationId, FugueList] = {}
        self._stop_positions = Registers[OperationId, _StopPosition]()
        self._stop_deletions = Registers[OperationId, bool]()
        self._stop_fields = Registers[tuple[OperationId, StopField], str | None]()
        self._stop_locations = Registers[OperationId, Location | None]()
        # The vote of each user on each stop.
        self._votes = defaultdict[OperationId, Registers[str, bool | None]](Registers)
        # When each traveller and expense was added, also those that are deleted.
        self._travellers: dict[OperationId, Timestamp] = {}
        self._traveller_names = Registers[OperationId, str]()
        self._traveller_members = Registers[OperationId, str | None]()
        self._traveller_deletions = Registers[OperationId, bool]()
        self._expenses: dict[OperationId, Timestamp] = {}
        self._revisions = Registers[OperationId, Revision]()
        self._expense_deletions = Registers[OperationId, bool]()
        for operation in snapshot.operations:
            self._merge(operation)

    def set_trip_field(self, field: TripField, value: str, *, now_ms: int) -> Operation:
        """Change a field here and return the operation to send to the other replicas.

        now_ms is the wall clock in milliseconds since the Unix epoch.
        """
        return self._change(SetTripField(field, value), now_ms)

    def add_day(self, *, after: OperationId | None, now_ms: int) -> Operation:
        """Add a day directly after another one, or first if after is None.

        The ID of the returned operation is the ID of the day.
        """
        return self._change(AddDay(self._place_after(after)), now_ms)

    def move_day(self, day: OperationId, *, after: OperationId | None, now_ms: int) -> Operation:
        """Move a day directly after another one, or first if after is None."""
        self._require_day(day)
        return self._change(MoveDay(day, self._place_after(after)), now_ms)

    def delete_day(self, day: OperationId, *, now_ms: int) -> Operation:
        self._require_day(day)
        return self._change(DeleteDay(day), now_ms)

    def restore_day(self, day: OperationId, *, now_ms: int) -> Operation:
        """Bring back a deleted day, to where the winning move put it."""
        if not self._day_deletions.get(day):
            raise ValueError("the day is not deleted")
        return self._change(RestoreDay(day), now_ms)

    def add_stop(
        self, *, day: OperationId | None, after: OperationId | None, now_ms: int
    ) -> Operation:
        """Add a stop to a day, or to Ideas if day is None.

        It goes directly after another stop shown there, or first if after is None. The ID of the
        returned operation is the ID of the stop.
        """
        return self._change(AddStop(day, self._stop_place_after(day, after)), now_ms)

    def move_stop(
        self,
        stop: OperationId,
        *,
        day: OperationId | None,
        after: OperationId | None,
        now_ms: int,
    ) -> Operation:
        """Move a stop to where add_stop would add one."""
        self._require_stop(stop)
        return self._change(MoveStop(stop, day, self._stop_place_after(day, after)), now_ms)

    def set_stop_field(
        self, stop: OperationId, field: StopField, value: str | None, *, now_ms: int
    ) -> Operation:
        """Change a field of a stop, or clear it with None."""
        self._require_stop(stop)
        return self._change(SetStopField(stop, field, value), now_ms)

    def set_stop_location(
        self, stop: OperationId, location: Location | None, *, now_ms: int
    ) -> Operation:
        """Change the location of a stop, or clear it with None."""
        self._require_stop(stop)
        return self._change(SetStopLocation(stop, location), now_ms)

    def set_vote(self, stop: OperationId, value: bool | None, *, now_ms: int) -> Operation:
        """Vote yes (True) or no (False) as this replica's user, or take the vote back (None)."""
        self._require_stop(stop)
        return self._change(SetVote(stop, value), now_ms)

    def delete_stop(self, stop: OperationId, *, now_ms: int) -> Operation:
        self._require_stop(stop)
        return self._change(DeleteStop(stop), now_ms)

    def restore_stop(self, stop: OperationId, *, now_ms: int) -> Operation:
        """Bring back a deleted stop, with the changes and moves made to it meanwhile."""
        if not self._stop_deletions.get(stop):
            raise ValueError("the stop is not deleted")
        return self._change(RestoreStop(stop), now_ms)

    def add_traveller(self, name: str, *, now_ms: int) -> Operation:
        """Add a traveller. The ID of the returned operation is the ID of the traveller."""
        return self._change(AddTraveller(name), now_ms)

    def set_traveller_name(self, traveller: OperationId, name: str, *, now_ms: int) -> Operation:
        self._require_traveller(traveller)
        return self._change(SetTravellerName(traveller, name), now_ms)

    def set_traveller_member(
        self, traveller: OperationId, member: str | None, *, now_ms: int
    ) -> Operation:
        """Link a traveller to a member, by the ID of that user, or to nobody with None."""
        self._require_traveller(traveller)
        return self._change(SetTravellerMember(traveller, member), now_ms)

    def delete_traveller(self, traveller: OperationId, *, now_ms: int) -> Operation:
        """Take a traveller off the trip. Their expenses stay and still count."""
        self._require_traveller(traveller)
        return self._change(DeleteTraveller(traveller), now_ms)

    def restore_traveller(self, traveller: OperationId, *, now_ms: int) -> Operation:
        """Bring back a deleted traveller, with the changes made to them meanwhile."""
        if not self._traveller_deletions.get(traveller):
            raise ValueError("the traveller is not deleted")
        return self._change(RestoreTraveller(traveller), now_ms)

    def add_expense(self, revision: Revision, *, now_ms: int) -> Operation:
        """Add an expense. The ID of the returned operation is the ID of the expense.

        A repayment is an expense paid by one traveller entirely for another. Deleted travellers
        can be part of an expense, so that they can settle what they owe.
        """
        self._require_known_travellers(revision)
        return self._change(AddExpense(revision), now_ms)

    def correct_expense(
        self, expense: OperationId, revision: Revision, *, now_ms: int
    ) -> Operation:
        """Replace everything that an expense says."""
        self._require_expense(expense)
        self._require_known_travellers(revision)
        return self._change(CorrectExpense(expense, revision), now_ms)

    def delete_expense(self, expense: OperationId, *, now_ms: int) -> Operation:
        self._require_expense(expense)
        return self._change(DeleteExpense(expense), now_ms)

    def restore_expense(self, expense: OperationId, *, now_ms: int) -> Operation:
        """Bring back a deleted expense, with the latest revision added to it meanwhile."""
        if not self._expense_deletions.get(expense):
            raise ValueError("the expense is not deleted")
        return self._change(RestoreExpense(expense), now_ms)

    def receive(self, operations: Iterable[Operation]) -> None:
        """Take in operations from elsewhere, in any order and any number of times.

        An operation is held, and does not show, until the earlier ones of its replica and the ones
        it refers to are here.
        """
        for operation in operations:
            arrived = [operation]
            while arrived:
                candidate = arrived.pop()
                if self._has(candidate.id):
                    continue
                missing = self._first_missing(candidate)
                if missing is None:
                    self._apply(candidate)
                    arrived.extend(self._held.pop(candidate.id, {}).values())
                else:
                    self._held.setdefault(missing, {}).setdefault(candidate.id, candidate)

    def restamp(
        self, operations: Iterable[Operation], *, server_ms: int, lead_ms: int
    ) -> list[Operation]:
        """Take in pending operations, after correcting those that a wrong clock put in the future.

        server_ms is the server's time, and lead_ms how far the clock that they were made with is
        ahead of it. An operation too far ahead gets the time at which it was really made, but
        always comes after everything else here. Returns all of them in their original order, as
        they are now.

        No other replica may have them (ADR 0023), and neither may this one.
        """
        restamped = []
        latest = self._latest
        for operation in sorted(operations, key=lambda each: (each.timestamp, each.id)):
            if self._has(operation.id):
                raise ValueError("the operation already has its timestamp here")
            made_ms = operation.timestamp.wall_ms
            if made_ms > server_ms + MAX_CLOCK_LEAD_MS:
                timestamp = latest.next(min(made_ms - lead_ms, server_ms))
                operation = replace(operation, timestamp=timestamp)
            # Not self._latest, which leaves out what is held.
            latest = max(latest, operation.timestamp)
            restamped.append(operation)
        self.receive(restamped)
        return restamped

    def trip(self) -> Trip:
        start_date = self._fields.get("start_date")
        stops = self._stops_by(self._shown_in)
        expenses = self._read_expenses(deleted=False)
        involved = {each for expense in expenses for each in expense.revision.travellers}
        travellers = self._read_travellers()
        return Trip(
            name=self._fields.get("name"),
            start_date=start_date,
            destination=self._fields.get("destination"),
            days=tuple(
                Day(day, _date_after(start_date, index), stops.get(day, ()))
                for index, day in enumerate(self._read_days(deleted=False))
            ),
            ideas=stops.get(None, ()),
            travellers=tuple(
                each for each in travellers if not self._traveller_deletions.get(each.id)
            ),
            removed_travellers=tuple(
                each
                for each in travellers
                if self._traveller_deletions.get(each.id) and each.id in involved
            ),
            expenses=expenses,
            balances=balances(expense.revision for expense in expenses),
        )

    def deleted(self) -> Deleted:
        stops = self._stops_by(lambda position: position.day)
        return Deleted(
            days=tuple(Day(day, None, stops.get(day, ())) for day in self._read_days(deleted=True)),
            stops=tuple(
                self._read_stop(stop)
                for stop in sorted(self._stop_positions.values())
                if self._stop_deletions.get(stop)
            ),
            travellers=tuple(
                each for each in self._read_travellers() if self._traveller_deletions.get(each.id)
            ),
            expenses=self._read_expenses(deleted=True),
        )

    def version_vector(self) -> dict[str, int]:
        """The last sequence number applied from each replica. Held operations do not count."""
        return dict(self._vector)

    def missing_from(self, version_vector: Mapping[str, int]) -> list[Operation]:
        """The operations applied here that a replica with this version vector does not have.

        Raises ValueError if it lacks some that the snapshot this replica started from covers. They
        cannot be listed here, so it needs a snapshot instead.
        """
        if any(
            seq > version_vector.get(replica_id, 0)
            for replica_id, seq in self._snapshot_vector.items()
        ):
            raise ValueError("operations from before the snapshot are missing")
        return [
            operation
            for operation in self._applied
            if operation.id.seq > version_vector.get(operation.id.replica_id, 0)
        ]

    def snapshot(self) -> Snapshot:
        """The trip as it is here, for a replica to start from. Held operations are left out."""
        needed = {
            *self._day_places,
            *self._list_of_place,
            *self._fields.winner_ids(),
            *self._day_deletions.winner_ids(),
            *self._stop_deletions.winner_ids(),
            *self._stop_fields.winner_ids(),
            *self._stop_locations.winner_ids(),
            *(winner for votes in self._votes.values() for winner in votes.winner_ids()),
            *self._travellers,
            *self._traveller_names.winner_ids(),
            *self._traveller_members.winner_ids(),
            *self._traveller_deletions.winner_ids(),
            *self._expenses,
            *self._revisions.winner_ids(),
            *self._expense_deletions.winner_ids(),
        }
        operations = (*self._snapshot_operations, *self._applied)
        return Snapshot(
            version_vector=self.version_vector(),
            latest_timestamp=self._latest,
            operations=tuple(operation for operation in operations if operation.id in needed),
        )

    @classmethod
    def combine_snapshots(cls, first: Snapshot, second: Snapshot) -> Snapshot:
        """One snapshot of the same trip that covers everything that either of them covers."""
        combined = cls("0", "0", first)
        # What the first one covers and does not hold no longer matters.
        added = [each for each in second.operations if not combined._has(each.id)]
        for operation in added:
            combined._merge(operation)
        combined._applied.extend(added)
        combined._latest = max(combined._latest, second.latest_timestamp)
        for replica_id, seq in second.version_vector.items():
            combined._vector[replica_id] = max(seq, combined._vector.get(replica_id, 0))
        return combined.snapshot()

    def _change(self, change: Change, now_ms: int) -> Operation:
        operation = Operation(
            id=OperationId(self._replica_id, self._vector.get(self._replica_id, 0) + 1),
            timestamp=self._latest.next(now_ms),
            author=self._author,
            change=change,
        )
        self.receive([operation])
        return operation

    def _has(self, operation_id: OperationId) -> bool:
        return operation_id.seq <= self._vector.get(operation_id.replica_id, 0)

    def _first_missing(self, operation: Operation) -> OperationId | None:
        """The first operation not applied here that this one has to wait for."""
        replica_id, seq = operation.id.replica_id, operation.id.seq
        previous = () if seq == 1 else (OperationId(replica_id, seq - 1),)
        needed = (*previous, *operation.change.references)
        return next((each for each in needed if not self._has(each)), None)

    def _apply(self, operation: Operation) -> None:
        self._vector[operation.id.replica_id] = operation.id.seq
        self._applied.append(operation)
        self._merge(operation)

    def _merge(self, operation: Operation) -> None:
        self._latest = max(self._latest, operation.timestamp)
        match operation.change:
            case SetTripField(field, value):
                self._fields.write(field, value, operation)
            case AddDay(place):
                self._put_day(operation.id, place, operation)
            case MoveDay(day, place):
                if self._day_positions.get(day) is not None:
                    self._put_day(day, place, operation)
            case DeleteDay(day):
                self._day_deletions.write(day, True, operation)
            case RestoreDay(day):
                self._day_deletions.write(day, False, operation)
            case AddStop(target_day, place):
                self._put_stop(operation.id, target_day, place, operation)
            case MoveStop(stop, target_day, place):
                if self._stop_positions.get(stop) is not None:
                    self._put_stop(stop, target_day, place, operation)
            case SetStopField(stop, stop_field, text):
                self._stop_fields.write((stop, stop_field), text, operation)
            case SetStopLocation(stop, location):
                self._stop_locations.write(stop, location, operation)
            case SetVote(stop, vote):
                self._votes[stop].write(operation.author, vote, operation)
            case DeleteStop(stop):
                self._stop_deletions.write(stop, True, operation)
            case RestoreStop(stop):
                self._stop_deletions.write(stop, False, operation)
            case AddTraveller(name):
                self._travellers[operation.id] = operation.timestamp
                self._traveller_names.write(operation.id, name, operation)
            case SetTravellerName(traveller, name):
                self._traveller_names.write(traveller, name, operation)
            case SetTravellerMember(traveller, member):
                self._traveller_members.write(traveller, member, operation)
            case DeleteTraveller(traveller):
                self._traveller_deletions.write(traveller, True, operation)
            case RestoreTraveller(traveller):
                self._traveller_deletions.write(traveller, False, operation)
            case AddExpense(revision):
                if self._knows_travellers(revision):
                    self._expenses[operation.id] = operation.timestamp
                    self._revisions.write(operation.id, revision, operation)
            case CorrectExpense(expense, revision):
                if expense in self._expenses and self._knows_travellers(revision):
                    self._revisions.write(expense, revision, operation)
            case DeleteExpense(expense):
                self._expense_deletions.write(expense, True, operation)
            case RestoreExpense(expense):
                self._expense_deletions.write(expense, False, operation)

    def _put_day(self, day: OperationId, place: Place, operation: Operation) -> None:
        # Raising here would block the replica that made it, so it has no effect instead.
        if place.parent not in self._day_places:
            return
        self._day_places.add(operation.id, place)
        self._day_positions.write(day, operation.id, operation)

    def _put_stop(
        self, stop: OperationId, day: OperationId | None, place: Place, operation: Operation
    ) -> None:
        if day is not None and self._day_positions.get(day) is None:
            return
        own_places = self._stop_places[day]
        places = own_places if place.parent is None else self._list_of_place.get(place.parent)
        # Only a stop in Ideas can be in another list, because it may follow one of a deleted day.
        if places is None or (day is not None and places is not own_places):
            return
        places.add(operation.id, place)
        self._list_of_place[operation.id] = places
        self._stop_positions.write(stop, _StopPosition(day, operation.id), operation)

    def _read_days(self, *, deleted: bool) -> list[OperationId]:
        day_in = {
            place_id: day
            for day, place_id in self._day_positions.values().items()
            if bool(self._day_deletions.get(day)) == deleted
        }
        return [day_in[place_id] for place_id in self._day_places if place_id in day_in]

    def _stops_by(
        self, day_of: Callable[[_StopPosition], OperationId | None]
    ) -> dict[OperationId | None, tuple[Stop, ...]]:
        """The stops that are not deleted, in order, by the day that this gives for each."""
        stop_in = {
            position.place_id: (stop, day_of(position))
            for stop, position in self._stop_positions.values().items()
            if not self._stop_deletions.get(stop)
        }
        found = defaultdict[OperationId | None, list[Stop]](list)
        # By the first place of each day, which has its ID, so that moving a day leaves Ideas alone.
        for list_day in (None, *self._day_places):
            for place_id in self._stop_places.get(list_day, ()):
                if place_id in stop_in:
                    stop, day = stop_in[place_id]
                    found[day].append(self._read_stop(stop))
        return {day: tuple(stops) for day, stops in found.items()}

    def _shown_in(self, position: _StopPosition) -> OperationId | None:
        """The day that shows a stop with this position, or None for Ideas."""
        if position.day is None or self._day_deletions.get(position.day):
            return None
        return position.day

    def _read_stop(self, stop: OperationId) -> Stop:
        votes = self._votes[stop].values() if stop in self._votes else {}
        return Stop(
            id=stop,
            name=self._stop_fields.get((stop, "name")),
            time=self._stop_fields.get((stop, "time")),
            notes=self._stop_fields.get((stop, "notes")),
            link=self._stop_fields.get((stop, "link")),
            location=self._stop_locations.get(stop),
            yes_votes=tuple(sorted(user for user, vote in votes.items() if vote is True)),
            no_votes=tuple(sorted(user for user, vote in votes.items() if vote is False)),
        )

    def _require_day(self, day: OperationId) -> None:
        if self._day_positions.get(day) is None or self._day_deletions.get(day):
            raise ValueError("the day is not on the trip")

    def _place_after(self, day: OperationId | None) -> Place:
        if day is None:
            return self._day_places.place_after(None)
        self._require_day(day)
        return self._day_places.place_after(self._day_positions.get(day))

    def _require_stop(self, stop: OperationId) -> _StopPosition:
        position = self._stop_positions.get(stop)
        if position is None or self._stop_deletions.get(stop):
            raise ValueError("the stop is not on the trip")
        return position

    def _stop_place_after(self, day: OperationId | None, stop: OperationId | None) -> Place:
        if day is not None:
            self._require_day(day)
        if stop is None:
            return self._stop_places[day].place_after(None)
        position = self._require_stop(stop)
        if self._shown_in(position) != day:
            raise ValueError("the stop to follow is somewhere else")
        return self._list_of_place[position.place_id].place_after(position.place_id)

    def _knows_travellers(self, revision: Revision) -> bool:
        return all(each in self._travellers for each in revision.travellers)

    def _read_expenses(self, *, deleted: bool) -> tuple[Expense, ...]:
        revisions = self._revisions.values()
        return tuple(
            Expense(expense, revisions[expense])
            for expense in _in_order_added(self._expenses)
            if bool(self._expense_deletions.get(expense)) == deleted
        )

    def _read_travellers(self) -> list[Traveller]:
        """Everyone who was ever added, also those that are deleted."""
        names = self._traveller_names.values()
        return [
            Traveller(each, names[each], self._traveller_members.get(each))
            for each in _in_order_added(self._travellers)
        ]

    def _require_traveller(self, traveller: OperationId) -> None:
        if traveller not in self._travellers or self._traveller_deletions.get(traveller):
            raise ValueError("the traveller is not on the trip")

    def _require_known_travellers(self, revision: Revision) -> None:
        if not self._knows_travellers(revision):
            raise ValueError("someone in the expense is not a traveller")

    def _require_expense(self, expense: OperationId) -> None:
        if expense not in self._expenses or self._expense_deletions.get(expense):
            raise ValueError("the expense is not on the trip")


def _in_order_added(added: Mapping[OperationId, Timestamp]) -> list[OperationId]:
    return sorted(added, key=lambda each: (added[each], each))


def _date_after(start_date: str | None, day_count: int) -> str | None:
    if start_date is None:
        return None
    start = date.fromisoformat(start_date)
    if day_count > (date.max - start).days:
        return None
    return (start + timedelta(days=day_count)).isoformat()
