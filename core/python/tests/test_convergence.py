"""Random changes on random replicas, delivered in random orders with duplicates.

One test has only Python replicas. The other also has TypeScript ones, which run in Node and are
driven over pipes. A new kind of change needs one more rule here, and one more method in
TypeScriptReplica. Everything else applies to it as it is.
"""

import atexit
import json
import os
import subprocess
from collections.abc import Iterable, Mapping
from dataclasses import replace
from functools import cache
from itertools import count
from pathlib import Path
from random import Random
from typing import Any

from hypothesis import settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, initialize, precondition, rule
from waypoint_core import (
    MAX_CLOCK_LEAD_MS,
    AddDay,
    AddExpense,
    AddStop,
    AddTraveller,
    Balance,
    CorrectExpense,
    Day,
    Deleted,
    DeleteDay,
    DeleteExpense,
    DeleteStop,
    DeleteTraveller,
    EqualSplit,
    ExactSplit,
    Expense,
    Location,
    MoveStop,
    Operation,
    OperationId,
    Replica,
    RestoreDay,
    RestoreExpense,
    RestoreStop,
    RestoreTraveller,
    Revision,
    SetStopField,
    SetStopLocation,
    SetTravellerMember,
    SetTravellerName,
    SetVote,
    Share,
    Snapshot,
    Split,
    Stop,
    StopField,
    Traveller,
    Trip,
    TripField,
    operation_from_json,
    operation_to_json,
    snapshot_from_json,
    snapshot_to_json,
)

QUICK_RUNS = 200
# The user of each replica. One user has two.
USERS = {"a": "f00d", "b": "f00d", "c": "beef"}
NAMES = count()
REPLICA_PROCESS = Path(__file__).parents[2] / "typescript/tests/replica-process.ts"

# A replica that is replaced gets a new ID, but keeps its key in USERS.
replica_ids = st.sampled_from(list(USERS))
# So few times that clocks often tie, and often run backwards.
few_times = st.integers(min_value=0, max_value=3)
# Some clocks are more than a minute fast.
times = few_times | few_times.map(lambda time: time + MAX_CLOCK_LEAD_MS + 1)
# Everything a text field accepts: no NUL and no lone surrogates.
texts = st.text(st.characters(exclude_characters="\0", exclude_categories=["Cs"]), max_size=3)
text_fields: st.SearchStrategy[TripField] = st.sampled_from(["name", "destination"])
stop_changes: st.SearchStrategy[tuple[StopField, str | None]] = st.one_of(
    st.tuples(st.sampled_from(["name", "notes"]), st.none() | texts),
    st.tuples(st.just("time"), st.none() | st.times().map(lambda time: f"{time:%H:%M}")),
    st.tuples(st.just("link"), st.none() | texts.map(lambda text: f"https://{text}")),
)
locations = st.none() | st.builds(
    Location,
    st.integers(min_value=-90_000_000, max_value=90_000_000),
    st.integers(min_value=-180_000_000, max_value=180_000_000),
)

# So few currencies that expenses often share one.
currencies = st.sampled_from(["EUR", "JPY"])


@st.composite
def revisions(draw: st.DrawFn, travellers: list[OperationId]) -> Revision:
    split_between = draw(st.lists(st.sampled_from(travellers), min_size=1, unique=True))
    description, currency = draw(texts), draw(currencies)
    payer = draw(st.sampled_from(travellers))
    if draw(st.booleans()):
        # So small that some travellers often carry nothing.
        amount = draw(st.integers(min_value=1, max_value=20))
        return Revision(description, amount, currency, payer, EqualSplit(tuple(split_between)))
    amounts = st.integers(min_value=1, max_value=9)
    shares = tuple(Share(traveller, draw(amounts)) for traveller in split_between)
    amount = sum(share.amount for share in shares)
    return Revision(description, amount, currency, payer, ExactSplit(shares))


# The stops of each day, and of Ideas under None.
type Layout = dict[OperationId | None, list[Stop]]


@cache
def typescript_process() -> subprocess.Popen[str]:
    # Node 22 before 22.18 needs the flag. Later versions accept it.
    process = subprocess.Popen(
        ["node", "--experimental-strip-types", "--no-warnings", str(REPLICA_PROCESS)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    atexit.register(process.communicate)
    return process


def call_typescript(name: str, method: str, *arguments: object) -> Any:
    """Call a method of a TypeScript replica, as replica-process.ts describes."""
    process = typescript_process()
    assert process.stdin is not None
    assert process.stdout is not None
    # In ASCII, because Node also ends a line at U+2028.
    process.stdin.write(json.dumps([name, method, arguments]) + "\n")
    process.stdin.flush()
    answer = json.loads(process.stdout.readline())
    if "error" in answer:
        raise RuntimeError(answer["error"])
    return answer["result"]


def id_to_typescript(operation_id: OperationId | None) -> dict[str, object] | None:
    if operation_id is None:
        return None
    return {"replicaId": operation_id.replica_id, "seq": operation_id.seq}


def id_from_json(value: dict[str, Any]) -> OperationId:
    return OperationId(value["replica_id"], value["seq"])


def stop_from_json(value: dict[str, Any]) -> Stop:
    location = value["location"]
    return Stop(
        id=id_from_json(value["id"]),
        name=value["name"],
        time=value["time"],
        notes=value["notes"],
        link=value["link"],
        location=None if location is None else Location(**location),
        yes_votes=tuple(value["yes_votes"]),
        no_votes=tuple(value["no_votes"]),
    )


def day_from_json(value: dict[str, Any]) -> Day:
    return Day(id_from_json(value["id"]), value["date"], tuple(map(stop_from_json, value["stops"])))


def expense_from_json(value: dict[str, Any]) -> Expense:
    return Expense(id_from_json(value["id"]), revision_from_json(value["revision"]))


def deleted_from_json(value: dict[str, Any]) -> Deleted:
    return Deleted(
        days=tuple(map(day_from_json, value.get("days", ()))),
        stops=tuple(map(stop_from_json, value.get("stops", ()))),
        travellers=tuple(map(traveller_from_json, value.get("travellers", ()))),
        expenses=tuple(map(expense_from_json, value.get("expenses", ()))),
    )


def trip_from_json(value: dict[str, Any]) -> Trip:
    return Trip(
        name=value["name"],
        start_date=value["start_date"],
        destination=value["destination"],
        days=tuple(map(day_from_json, value["days"])),
        ideas=tuple(map(stop_from_json, value["ideas"])),
        travellers=tuple(map(traveller_from_json, value["travellers"])),
        removed_travellers=tuple(map(traveller_from_json, value["removed_travellers"])),
        expenses=tuple(map(expense_from_json, value["expenses"])),
        balances=tuple(
            Balance(each["currency"], id_from_json(each["traveller"]), each["amount"])
            for each in value["balances"]
        ),
    )


def traveller_from_json(value: dict[str, Any]) -> Traveller:
    return Traveller(id_from_json(value["id"]), value["name"], value["member"])


def revision_from_json(value: dict[str, Any]) -> Revision:
    split: Split
    if value["split"]["type"] == "equal":
        split = EqualSplit(tuple(map(id_from_json, value["split"]["travellers"])))
    else:
        split = ExactSplit(
            tuple(
                Share(id_from_json(share["traveller"]), share["amount"])
                for share in value["split"]["shares"]
            )
        )
    payer = id_from_json(value["payer"])
    return Revision(value["description"], value["amount"], value["currency"], payer, split)


def revision_to_typescript(revision: Revision) -> dict[str, object]:
    match revision.split:
        case EqualSplit(travellers):
            split: dict[str, object] = {
                "type": "equal",
                "travellers": list(map(id_to_typescript, travellers)),
            }
        case ExactSplit(shares):
            split = {
                "type": "exact",
                "shares": [
                    {"traveller": id_to_typescript(share.traveller), "amount": share.amount}
                    for share in shares
                ],
            }
    return {
        "description": revision.description,
        "amount": revision.amount,
        "currency": revision.currency,
        "payer": id_to_typescript(revision.payer),
        "split": split,
    }


class TypeScriptReplica:
    """A replica of the TypeScript core, with the interface of the Python one."""

    def __init__(self, replica_id: str, author: str, snapshot: Snapshot | None = None) -> None:
        # Not the replica ID, which a reopened replica shares with the one it replaces.
        self._name = str(next(NAMES))
        start = None if snapshot is None else snapshot_to_json(snapshot)
        call_typescript(self._name, "start", replica_id, author, start)
        # Kept until the next change, because the rules read the trip very often.
        self._trip: Trip | None = None

    def set_trip_field(self, field: TripField, value: str, *, now_ms: int) -> Operation:
        return self._change("setTripField", field, value, now_ms=now_ms)

    def add_day(self, *, after: OperationId | None, now_ms: int) -> Operation:
        return self._change("addDay", after=id_to_typescript(after), now_ms=now_ms)

    def move_day(self, day: OperationId, *, after: OperationId | None, now_ms: int) -> Operation:
        return self._change(
            "moveDay", id_to_typescript(day), after=id_to_typescript(after), now_ms=now_ms
        )

    def delete_day(self, day: OperationId, *, now_ms: int) -> Operation:
        return self._change("deleteDay", id_to_typescript(day), now_ms=now_ms)

    def restore_day(self, day: OperationId, *, now_ms: int) -> Operation:
        return self._change("restoreDay", id_to_typescript(day), now_ms=now_ms)

    def add_stop(
        self, *, day: OperationId | None, after: OperationId | None, now_ms: int
    ) -> Operation:
        return self._change(
            "addStop", day=id_to_typescript(day), after=id_to_typescript(after), now_ms=now_ms
        )

    def move_stop(
        self,
        stop: OperationId,
        *,
        day: OperationId | None,
        after: OperationId | None,
        now_ms: int,
    ) -> Operation:
        return self._change(
            "moveStop",
            id_to_typescript(stop),
            day=id_to_typescript(day),
            after=id_to_typescript(after),
            now_ms=now_ms,
        )

    def set_stop_field(
        self, stop: OperationId, field: StopField, value: str | None, *, now_ms: int
    ) -> Operation:
        return self._change("setStopField", id_to_typescript(stop), field, value, now_ms=now_ms)

    def set_stop_location(
        self, stop: OperationId, location: Location | None, *, now_ms: int
    ) -> Operation:
        point = location and {
            "latitudeE6": location.latitude_e6,
            "longitudeE6": location.longitude_e6,
        }
        return self._change("setStopLocation", id_to_typescript(stop), point, now_ms=now_ms)

    def set_vote(self, stop: OperationId, value: bool | None, *, now_ms: int) -> Operation:
        return self._change("setVote", id_to_typescript(stop), value, now_ms=now_ms)

    def delete_stop(self, stop: OperationId, *, now_ms: int) -> Operation:
        return self._change("deleteStop", id_to_typescript(stop), now_ms=now_ms)

    def restore_stop(self, stop: OperationId, *, now_ms: int) -> Operation:
        return self._change("restoreStop", id_to_typescript(stop), now_ms=now_ms)

    def add_traveller(self, name: str, *, now_ms: int) -> Operation:
        return self._change("addTraveller", name, now_ms=now_ms)

    def set_traveller_name(self, traveller: OperationId, name: str, *, now_ms: int) -> Operation:
        return self._change("setTravellerName", id_to_typescript(traveller), name, now_ms=now_ms)

    def set_traveller_member(
        self, traveller: OperationId, member: str | None, *, now_ms: int
    ) -> Operation:
        return self._change(
            "setTravellerMember", id_to_typescript(traveller), member, now_ms=now_ms
        )

    def delete_traveller(self, traveller: OperationId, *, now_ms: int) -> Operation:
        return self._change("deleteTraveller", id_to_typescript(traveller), now_ms=now_ms)

    def restore_traveller(self, traveller: OperationId, *, now_ms: int) -> Operation:
        return self._change("restoreTraveller", id_to_typescript(traveller), now_ms=now_ms)

    def add_expense(self, revision: Revision, *, now_ms: int) -> Operation:
        return self._change("addExpense", revision_to_typescript(revision), now_ms=now_ms)

    def correct_expense(
        self, expense: OperationId, revision: Revision, *, now_ms: int
    ) -> Operation:
        return self._change(
            "correctExpense",
            id_to_typescript(expense),
            revision_to_typescript(revision),
            now_ms=now_ms,
        )

    def delete_expense(self, expense: OperationId, *, now_ms: int) -> Operation:
        return self._change("deleteExpense", id_to_typescript(expense), now_ms=now_ms)

    def restore_expense(self, expense: OperationId, *, now_ms: int) -> Operation:
        return self._change("restoreExpense", id_to_typescript(expense), now_ms=now_ms)

    def receive(self, operations: Iterable[Operation]) -> None:
        self._trip = None
        call_typescript(self._name, "receive", list(map(operation_to_json, operations)))

    def restamp(
        self, operations: Iterable[Operation], *, server_ms: int, lead_ms: int
    ) -> list[Operation]:
        self._trip = None
        restamped = call_typescript(
            self._name,
            "restamp",
            list(map(operation_to_json, operations)),
            {"serverMs": server_ms, "leadMs": lead_ms},
        )
        return list(map(operation_from_json, restamped))

    def trip(self) -> Trip:
        if self._trip is None:
            self._trip = trip_from_json(call_typescript(self._name, "trip"))
        return self._trip

    def deleted(self) -> Deleted:
        return deleted_from_json(call_typescript(self._name, "deleted"))

    def version_vector(self) -> dict[str, int]:
        vector: dict[str, int] = call_typescript(self._name, "versionVector")
        return vector

    def missing_from(self, version_vector: Mapping[str, int]) -> list[Operation]:
        try:
            missing = call_typescript(self._name, "missingFrom", dict(version_vector))
        except RuntimeError as error:
            if "before the snapshot" in str(error):
                raise ValueError(str(error)) from error
            raise
        return list(map(operation_from_json, missing))

    def snapshot(self) -> Snapshot:
        return snapshot_from_json(call_typescript(self._name, "snapshot"))

    def _change(
        self, method: str, *arguments: object, now_ms: int, **placement: object
    ) -> Operation:
        self._trip = None
        when = {**placement, "nowMs": now_ms}
        return operation_from_json(call_typescript(self._name, method, *arguments, when))


type AnyReplica = Replica | TypeScriptReplica


def with_added_after[Item](items: list[Item], added: Item, after: Item | None) -> list[Item]:
    index = 0 if after is None else items.index(after) + 1
    return [*items[:index], added, *items[index:]]


def new_stop(stop: OperationId) -> Stop:
    return Stop(stop, None, None, None, None, None, (), ())


def without(layout: Layout, stop: OperationId) -> Layout:
    return {day: [each for each in stops if each.id != stop] for day, stops in layout.items()}


def assert_only_day_differs(present: Layout, deleted: Layout, day: OperationId) -> None:
    """Deleting the day moves its stops to Ideas in their order, and disturbs nothing else."""
    assert len(deleted[None]) == len(present[None]) + len(present[day])
    for stops in (present[None], present[day]):
        assert [stop for stop in deleted[None] if stop in stops] == stops
    assert deleted == {
        other: deleted[None] if other is None else stops
        for other, stops in present.items()
        if other != day
    }


def in_order(operations: list[Operation]) -> list[Operation]:
    """The order in which last-writer-wins values are written, so that the last one wins."""
    return sorted(operations, key=lambda operation: (operation.timestamp, operation.id))


def undeleted_days(operations: list[Operation]) -> set[OperationId]:
    """Worked out from the operations alone, so that a lost or doubled day cannot go unnoticed."""
    last_changes = {
        operation.change.day: operation.change
        for operation in in_order(operations)
        if isinstance(operation.change, DeleteDay | RestoreDay)
    }
    return {
        operation.id
        for operation in operations
        if isinstance(operation.change, AddDay)
        and not isinstance(last_changes.get(operation.id), DeleteDay)
    }


def expected_stops(operations: list[Operation]) -> dict[OperationId | None, set[Stop]]:
    """The stops of each day and of Ideas, worked out from the operations alone."""
    # An added stop has no details yet, whatever its timestamp.
    stops = {
        operation.id: new_stop(operation.id)
        for operation in operations
        if isinstance(operation.change, AddStop)
    }
    day_of: dict[OperationId, OperationId | None] = {}
    deleted: set[OperationId] = set()
    for operation in in_order(operations):
        match operation.change:
            case AddStop(day, _):
                day_of[operation.id] = day
            case MoveStop(stop, day, _):
                day_of[stop] = day
            case SetStopField(stop, field, value):
                stops[stop] = with_field(stops[stop], field, value)
            case SetStopLocation(stop, location):
                stops[stop] = replace(stops[stop], location=location)
            case SetVote(stop, vote):
                stops[stop] = with_vote(stops[stop], operation.author, vote)
            case DeleteStop(stop):
                deleted.add(stop)
            case RestoreStop(stop):
                deleted.discard(stop)
    days = undeleted_days(operations)
    expected: dict[OperationId | None, set[Stop]] = {day: set() for day in (None, *days)}
    for stop in stops.keys() - deleted:
        day = day_of[stop]
        expected[day if day in days else None].add(stops[stop])
    return expected


def expected_travellers(operations: list[Operation]) -> tuple[list[Traveller], set[OperationId]]:
    """Everyone ever added, in that order, and who of them is deleted."""
    travellers = {
        operation.id: Traveller(operation.id, operation.change.name, None)
        for operation in in_order(operations)
        if isinstance(operation.change, AddTraveller)
    }
    deleted: set[OperationId] = set()
    for operation in in_order(operations):
        match operation.change:
            case SetTravellerName(traveller, name):
                travellers[traveller] = replace(travellers[traveller], name=name)
            case SetTravellerMember(traveller, member):
                travellers[traveller] = replace(travellers[traveller], member=member)
            case DeleteTraveller(traveller):
                deleted.add(traveller)
            case RestoreTraveller(traveller):
                deleted.discard(traveller)
    return list(travellers.values()), deleted


def expected_expenses(operations: list[Operation]) -> list[Expense]:
    """The expenses on the trip in the order they were added, each with its latest revision."""
    latest: dict[OperationId, Revision] = {}
    deleted: set[OperationId] = set()
    for operation in in_order(operations):
        match operation.change:
            case AddExpense(revision):
                latest[operation.id] = revision
            case CorrectExpense(expense, revision):
                latest[expense] = revision
            case DeleteExpense(expense):
                deleted.add(expense)
            case RestoreExpense(expense):
                deleted.discard(expense)
    return [
        Expense(expense, revision) for expense, revision in latest.items() if expense not in deleted
    ]


def carried(revision: Revision) -> dict[OperationId, int]:
    """What each traveller carries, handing out an equal split one unit at a time."""
    if isinstance(revision.split, ExactSplit):
        return {share.traveller: share.amount for share in revision.split.shares}
    turns = sorted(revision.split.travellers)
    parts = dict.fromkeys(turns, 0)
    for unit in range(revision.amount):
        parts[turns[unit % len(turns)]] += 1
    return parts


def expected_balances(expenses: list[Expense]) -> list[Balance]:
    amounts: dict[tuple[str, OperationId], int] = {}
    for expense in expenses:
        revision = expense.revision
        paid = {revision.payer: revision.amount}
        parts = carried(revision)
        for traveller in {*paid, *parts}:
            key = (revision.currency, traveller)
            change = paid.get(traveller, 0) - parts.get(traveller, 0)
            amounts[key] = amounts.get(key, 0) + change
    return [Balance(*key, amount) for key, amount in sorted(amounts.items())]


def assert_expected_money(trip: Trip, operations: list[Operation]) -> None:
    """Who is travelling, what was spent and who owes whom, from the operations alone."""
    travellers, deleted = expected_travellers(operations)
    expenses = expected_expenses(operations)
    balances = expected_balances(expenses)
    involved = {balance.traveller for balance in balances}
    assert list(trip.travellers) == [each for each in travellers if each.id not in deleted]
    assert list(trip.removed_travellers) == [
        each for each in travellers if each.id in deleted and each.id in involved
    ]
    assert list(trip.expenses) == expenses
    assert list(trip.balances) == balances
    for currency in {balance.currency for balance in balances}:
        assert sum(each.amount for each in balances if each.currency == currency) == 0


def with_field(stop: Stop, field: StopField, value: str | None) -> Stop:
    match field:
        case "name":
            return replace(stop, name=value)
        case "time":
            return replace(stop, time=value)
        case "notes":
            return replace(stop, notes=value)
        case "link":
            return replace(stop, link=value)


def with_vote(stop: Stop, user: str, vote: bool | None) -> Stop:
    yes_votes = {*stop.yes_votes} - {user} | ({user} if vote is True else set())
    no_votes = {*stop.no_votes} - {user} | ({user} if vote is False else set())
    return replace(stop, yes_votes=tuple(sorted(yes_votes)), no_votes=tuple(sorted(no_votes)))


class ConvergenceMachine(RuleBasedStateMachine):
    # The first letters of the IDs of TypeScript replicas.
    typescript_ids = ""

    def __init__(self) -> None:
        super().__init__()
        self.replicas = {key: self.new_replica(key, user) for key, user in USERS.items()}
        self.replica_ids = {key: key for key in USERS}
        self.operations: list[Operation] = []
        # Those that may be on another replica, so that they must stay as they are.
        self.sent: set[OperationId] = set()
        self.random = Random(0)

    @initialize(seed=st.integers(min_value=0, max_value=2**32))
    def choose_final_order(self, seed: int) -> None:
        self.random = Random(seed)

    @rule(replica_id=replica_ids, field=text_fields, value=texts, now_ms=times)
    def set_text(self, replica_id: str, field: TripField, value: str, now_ms: int) -> None:
        self.set_trip_field(replica_id, field, value, now_ms)

    @rule(replica_id=replica_ids, value=st.dates(), now_ms=times)
    def set_start_date(self, replica_id: str, value: object, now_ms: int) -> None:
        self.set_trip_field(replica_id, "start_date", str(value), now_ms)

    @rule(replica_id=replica_ids, now_ms=times, data=st.data())
    def add_day(self, replica_id: str, now_ms: int, data: st.DataObject) -> None:
        shown = self.shown_days(replica_id)
        after = data.draw(st.sampled_from([None, *shown]))
        added = self.replicas[replica_id].add_day(after=after, now_ms=now_ms)
        self.operations.append(added)
        assert self.shown_days(replica_id) == with_added_after(shown, added.id, after)

    @precondition(lambda self: self.replicas_showing_days())
    @rule(now_ms=times, data=st.data())
    def move_day(self, now_ms: int, data: st.DataObject) -> None:
        replica_id = data.draw(st.sampled_from(self.replicas_showing_days()))
        shown = self.shown_days(replica_id)
        day = data.draw(st.sampled_from(shown))
        others = [other for other in shown if other != day]
        after = data.draw(st.sampled_from([None, *others]))
        before = self.layout(replica_id)
        self.operations.append(self.replicas[replica_id].move_day(day, after=after, now_ms=now_ms))
        assert self.layout(replica_id) == before
        assert self.shown_days(replica_id) == with_added_after(others, day, after)

    @precondition(lambda self: self.replicas_showing_days())
    @rule(now_ms=times, data=st.data())
    def delete_day(self, now_ms: int, data: st.DataObject) -> None:
        replica_id = data.draw(st.sampled_from(self.replicas_showing_days()))
        shown = self.shown_days(replica_id)
        day = data.draw(st.sampled_from(shown))
        before = self.layout(replica_id)
        self.operations.append(self.replicas[replica_id].delete_day(day, now_ms=now_ms))
        assert self.shown_days(replica_id) == [other for other in shown if other != day]
        assert_only_day_differs(before, self.layout(replica_id), day)

    @precondition(lambda self: self.restorable_days())
    @rule(now_ms=times, data=st.data())
    def restore_day(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, day = data.draw(st.sampled_from(self.restorable_days()))
        shown = self.shown_days(replica_id)
        before = self.layout(replica_id)
        [deleted] = [each for each in self.replicas[replica_id].deleted().days if each.id == day]
        self.operations.append(self.replicas[replica_id].restore_day(day, now_ms=now_ms))
        assert self.layout(replica_id)[day] == list(deleted.stops)
        restored = self.shown_days(replica_id)
        assert day in restored
        assert [other for other in restored if other != day] == shown
        assert_only_day_differs(self.layout(replica_id), before, day)

    @rule(replica_id=replica_ids, now_ms=times, data=st.data())
    def add_stop(self, replica_id: str, now_ms: int, data: st.DataObject) -> None:
        before = self.layout(replica_id)
        day = data.draw(st.sampled_from(list(before)))
        after = data.draw(st.sampled_from([None, *before[day]]))
        added = self.replicas[replica_id].add_stop(
            day=day, after=None if after is None else after.id, now_ms=now_ms
        )
        self.operations.append(added)
        stop = new_stop(added.id)
        expected = {**before, day: with_added_after(before[day], stop, after)}
        assert self.layout(replica_id) == expected

    @precondition(lambda self: self.shown_stops())
    @rule(now_ms=times, data=st.data())
    def move_stop(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, stop = data.draw(st.sampled_from(self.shown_stops()))
        others = without(self.layout(replica_id), stop.id)
        day = data.draw(st.sampled_from(list(others)))
        after = data.draw(st.sampled_from([None, *others[day]]))
        moved = self.replicas[replica_id].move_stop(
            stop.id, day=day, after=None if after is None else after.id, now_ms=now_ms
        )
        self.operations.append(moved)
        expected = {**others, day: with_added_after(others[day], stop, after)}
        assert self.layout(replica_id) == expected

    @precondition(lambda self: self.shown_stops())
    @rule(change=stop_changes, now_ms=times, data=st.data())
    def set_stop_field(
        self, change: tuple[StopField, str | None], now_ms: int, data: st.DataObject
    ) -> None:
        replica_id, stop = data.draw(st.sampled_from(self.shown_stops()))
        field, value = change
        replica = self.replicas[replica_id]
        self.operations.append(replica.set_stop_field(stop.id, field, value, now_ms=now_ms))
        assert (replica_id, with_field(stop, field, value)) in self.shown_stops()

    @precondition(lambda self: self.shown_stops())
    @rule(location=locations, now_ms=times, data=st.data())
    def set_stop_location(
        self, location: Location | None, now_ms: int, data: st.DataObject
    ) -> None:
        replica_id, stop = data.draw(st.sampled_from(self.shown_stops()))
        replica = self.replicas[replica_id]
        self.operations.append(replica.set_stop_location(stop.id, location, now_ms=now_ms))
        assert (replica_id, replace(stop, location=location)) in self.shown_stops()

    @precondition(lambda self: self.shown_stops())
    @rule(vote=st.sampled_from([True, False, None]), now_ms=times, data=st.data())
    def set_vote(self, vote: bool | None, now_ms: int, data: st.DataObject) -> None:
        replica_id, stop = data.draw(st.sampled_from(self.shown_stops()))
        replica = self.replicas[replica_id]
        self.operations.append(replica.set_vote(stop.id, vote, now_ms=now_ms))
        assert (replica_id, with_vote(stop, USERS[replica_id], vote)) in self.shown_stops()

    @precondition(lambda self: self.shown_stops())
    @rule(now_ms=times, data=st.data())
    def delete_stop(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, stop = data.draw(st.sampled_from(self.shown_stops()))
        others = without(self.layout(replica_id), stop.id)
        self.operations.append(self.replicas[replica_id].delete_stop(stop.id, now_ms=now_ms))
        assert self.layout(replica_id) == others

    @precondition(lambda self: self.restorable_stops())
    @rule(now_ms=times, data=st.data())
    def restore_stop(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, stop = data.draw(st.sampled_from(self.restorable_stops()))
        before = self.layout(replica_id)
        [deleted] = [each for each in self.replicas[replica_id].deleted().stops if each.id == stop]
        self.operations.append(self.replicas[replica_id].restore_stop(stop, now_ms=now_ms))
        assert (replica_id, deleted) in self.shown_stops()
        restored = self.layout(replica_id)
        assert [each.id for stops in restored.values() for each in stops].count(stop) == 1
        assert without(restored, stop) == before

    @rule(replica_id=replica_ids, name=texts, now_ms=times)
    def add_traveller(self, replica_id: str, name: str, now_ms: int) -> None:
        self.record_change(replica_id, self.replicas[replica_id].add_traveller(name, now_ms=now_ms))

    @precondition(lambda self: self.shown_travellers())
    @rule(name=texts, now_ms=times, data=st.data())
    def set_traveller_name(self, name: str, now_ms: int, data: st.DataObject) -> None:
        replica_id, traveller = data.draw(st.sampled_from(self.shown_travellers()))
        replica = self.replicas[replica_id]
        self.record_change(replica_id, replica.set_traveller_name(traveller, name, now_ms=now_ms))

    @precondition(lambda self: self.shown_travellers())
    @rule(member=st.sampled_from([None, *USERS.values()]), now_ms=times, data=st.data())
    def set_traveller_member(self, member: str | None, now_ms: int, data: st.DataObject) -> None:
        replica_id, traveller = data.draw(st.sampled_from(self.shown_travellers()))
        replica = self.replicas[replica_id]
        self.record_change(
            replica_id, replica.set_traveller_member(traveller, member, now_ms=now_ms)
        )

    @precondition(lambda self: self.shown_travellers())
    @rule(now_ms=times, data=st.data())
    def delete_traveller(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, traveller = data.draw(st.sampled_from(self.shown_travellers()))
        balances = self.replicas[replica_id].trip().balances
        self.record_change(
            replica_id, self.replicas[replica_id].delete_traveller(traveller, now_ms=now_ms)
        )
        assert self.replicas[replica_id].trip().balances == balances

    @precondition(lambda self: self.restorable_travellers())
    @rule(now_ms=times, data=st.data())
    def restore_traveller(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, traveller = data.draw(st.sampled_from(self.restorable_travellers()))
        replica = self.replicas[replica_id]
        [deleted] = [each for each in replica.deleted().travellers if each.id == traveller]
        self.record_change(replica_id, replica.restore_traveller(traveller, now_ms=now_ms))
        assert deleted in replica.trip().travellers

    @precondition(lambda self: self.known_travellers())
    @rule(now_ms=times, data=st.data())
    def add_expense(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, travellers = data.draw(st.sampled_from(self.known_travellers()))
        revision = data.draw(revisions(travellers))
        self.record_change(
            replica_id, self.replicas[replica_id].add_expense(revision, now_ms=now_ms)
        )

    @precondition(lambda self: self.shown_expenses())
    @rule(now_ms=times, data=st.data())
    def correct_expense(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, expense = data.draw(st.sampled_from(self.shown_expenses()))
        revision = data.draw(revisions(dict(self.known_travellers())[replica_id]))
        replica = self.replicas[replica_id]
        self.record_change(replica_id, replica.correct_expense(expense, revision, now_ms=now_ms))
        assert Expense(expense, revision) in replica.trip().expenses

    @precondition(lambda self: self.shown_expenses())
    @rule(now_ms=times, data=st.data())
    def delete_expense(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, expense = data.draw(st.sampled_from(self.shown_expenses()))
        self.record_change(
            replica_id, self.replicas[replica_id].delete_expense(expense, now_ms=now_ms)
        )

    @precondition(lambda self: self.restorable_expenses())
    @rule(now_ms=times, data=st.data())
    def restore_expense(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, expense = data.draw(st.sampled_from(self.restorable_expenses()))
        replica = self.replicas[replica_id]
        [deleted] = [each for each in replica.deleted().expenses if each.id == expense]
        self.record_change(replica_id, replica.restore_expense(expense, now_ms=now_ms))
        assert deleted in replica.trip().expenses

    @precondition(lambda self: self.operations)
    @rule(replica_id=replica_ids, data=st.data())
    def deliver_some(self, replica_id: str, data: st.DataObject) -> None:
        chosen = data.draw(st.lists(st.sampled_from(self.operations), min_size=1, max_size=5))
        self.deliver(replica_id, chosen)

    @rule(sender=replica_ids, receiver=replica_ids)
    def send_missing(self, sender: str, receiver: str) -> None:
        vector = self.replicas[receiver].version_vector()
        missing = [
            operation
            for operation in self.applied(sender)
            if operation.id.seq > vector.get(operation.id.replica_id, 0)
        ]
        try:
            listed = self.replicas[sender].missing_from(vector)
        except ValueError:
            # It started from a snapshot that covers some of them, so they come from history.
            listed = missing
        assert in_order(listed) == in_order(missing)
        self.deliver(receiver, listed)

    @rule(replica_id=replica_ids, source=replica_ids)
    def start_from_snapshot(self, replica_id: str, source: str) -> None:
        """Reopen a replica from its own snapshot, or replace it by a new one from another's."""
        if source != replica_id:
            self.replica_ids[replica_id] += "1"
            self.sent.update(operation.id for operation in self.applied(source))
        original = self.replicas[source]
        loaded = self.load_snapshot(original, self.replica_ids[replica_id], USERS[replica_id])
        assert loaded.trip() == original.trip()
        assert loaded.deleted() == original.deleted()
        assert loaded.version_vector() == original.version_vector()
        self.replicas[replica_id] = loaded

    @rule(replica_id=replica_ids, server_ms=few_times, lead_ms=times)
    def restamp(self, replica_id: str, server_ms: int, lead_ms: int) -> None:
        """Correct what is pending on a replica, as it does when it connects."""
        pending = self.pending(replica_id)
        ids = {operation.id for operation in pending}
        others = [each for each in self.applied(replica_id) if each.id not in ids]
        # The server never passes on an operation that is too far ahead of its clock.
        latest_ms = max((each.timestamp.wall_ms for each in others), default=0)
        server_ms = max(server_ms, latest_ms - MAX_CLOCK_LEAD_MS)
        before = self.replicas[replica_id].trip()

        corrected = self.new_replica(self.replica_ids[replica_id], USERS[replica_id])
        corrected.receive(others)
        restamped = corrected.restamp(pending, server_ms=server_ms, lead_ms=lead_ms)

        assert [each.id for each in in_order(restamped)] == [each.id for each in in_order(pending)]
        for original, now in zip(in_order(pending), restamped, strict=True):
            is_too_far_ahead = original.timestamp.wall_ms > server_ms + MAX_CLOCK_LEAD_MS
            assert is_too_far_ahead or now == original
        # They still win over everything that was seen here.
        assert corrected.trip() == before
        self.replicas[replica_id] = corrected
        self.operations = [each for each in self.operations if each.id not in ids] + restamped

    def pending(self, replica_id: str) -> list[Operation]:
        """The changes made here since the last one that may be on another replica."""
        own = [
            operation
            for operation in self.applied(replica_id)
            if operation.id.replica_id == self.replica_ids[replica_id]
        ]
        last_sent = max((each.id.seq for each in own if each.id in self.sent), default=0)
        return [operation for operation in own if operation.id.seq > last_sent]

    @rule(replica_id=replica_ids, source=replica_ids)
    def start_from_both_snapshots(self, replica_id: str, source: str) -> None:
        """Reopen a replica from its snapshot and one that may cover less, more or neither."""
        if source != replica_id:
            self.sent.update(operation.id for operation in self.applied(source))
        own, other = self.replicas[replica_id], self.replicas[source]
        combined = self.combine_snapshots(replica_id, own.snapshot(), other.snapshot())
        loaded = self.new_replica(self.replica_ids[replica_id], USERS[replica_id], combined)
        vectors = own.version_vector(), other.version_vector()
        assert loaded.version_vector() == {
            each: max(vector.get(each, 0) for vector in vectors)
            for each in vectors[0].keys() | vectors[1].keys()
        }
        self.replicas[replica_id] = loaded

    def combine_snapshots(self, replica_id: str, first: Snapshot, second: Snapshot) -> Snapshot:
        if replica_id not in self.typescript_ids:
            return Replica.combine_snapshots(first, second)
        snapshots = snapshot_to_json(first), snapshot_to_json(second)
        return snapshot_from_json(call_typescript("", "combineSnapshots", *snapshots))

    def set_trip_field(self, replica_id: str, field: TripField, value: str, now_ms: int) -> None:
        replica = self.replicas[replica_id]
        self.operations.append(replica.set_trip_field(field, value, now_ms=now_ms))
        # The replica has seen everything it shows, so its own change must win here.
        assert getattr(replica.trip(), field) == value

    def shown_days(self, replica_id: str) -> list[OperationId]:
        return [day.id for day in self.replicas[replica_id].trip().days]

    def replicas_showing_days(self) -> list[str]:
        return [replica_id for replica_id in self.replicas if self.shown_days(replica_id)]

    def applied(self, replica_id: str) -> list[Operation]:
        """The operations that a replica has, including those that its snapshot covers."""
        vector = self.replicas[replica_id].version_vector()
        return [
            operation
            for operation in self.operations
            if operation.id.seq <= vector.get(operation.id.replica_id, 0)
        ]

    def restorable_days(self) -> list[tuple[str, OperationId]]:
        return [
            (replica_id, operation.id)
            for replica_id in self.replicas
            for operation in self.applied(replica_id)
            if isinstance(operation.change, AddDay)
            and operation.id not in self.shown_days(replica_id)
        ]

    def layout(self, replica_id: str) -> Layout:
        trip = self.replicas[replica_id].trip()
        return {None: list(trip.ideas), **{day.id: list(day.stops) for day in trip.days}}

    def shown_stops(self) -> list[tuple[str, Stop]]:
        return [
            (replica_id, stop)
            for replica_id in self.replicas
            for stops in self.layout(replica_id).values()
            for stop in stops
        ]

    def restorable_stops(self) -> list[tuple[str, OperationId]]:
        shown = {(replica_id, stop.id) for replica_id, stop in self.shown_stops()}
        return [
            (replica_id, operation.id)
            for replica_id in self.replicas
            for operation in self.applied(replica_id)
            if isinstance(operation.change, AddStop) and (replica_id, operation.id) not in shown
        ]

    def record_change(self, replica_id: str, operation: Operation) -> None:
        """Record a change to the travellers or expenses, which must show here at once."""
        self.operations.append(operation)
        assert_expected_money(self.replicas[replica_id].trip(), self.applied(replica_id))

    def shown_travellers(self) -> list[tuple[str, OperationId]]:
        return [
            (replica_id, traveller.id)
            for replica_id, replica in self.replicas.items()
            for traveller in replica.trip().travellers
        ]

    def known_travellers(self) -> list[tuple[str, list[OperationId]]]:
        """Everyone that each replica knows of, if anyone, also those that are deleted."""
        known = [(replica_id, self.added(replica_id, AddTraveller)) for replica_id in self.replicas]
        return [(replica_id, travellers) for replica_id, travellers in known if travellers]

    def restorable_travellers(self) -> list[tuple[str, OperationId]]:
        shown = self.shown_travellers()
        return [
            (replica_id, traveller)
            for replica_id, travellers in self.known_travellers()
            for traveller in travellers
            if (replica_id, traveller) not in shown
        ]

    def shown_expenses(self) -> list[tuple[str, OperationId]]:
        return [
            (replica_id, expense.id)
            for replica_id, replica in self.replicas.items()
            for expense in replica.trip().expenses
        ]

    def restorable_expenses(self) -> list[tuple[str, OperationId]]:
        shown = self.shown_expenses()
        return [
            (replica_id, expense)
            for replica_id in self.replicas
            for expense in self.added(replica_id, AddExpense)
            if (replica_id, expense) not in shown
        ]

    def added(self, replica_id: str, kind: type[AddTraveller | AddExpense]) -> list[OperationId]:
        return [
            operation.id
            for operation in self.applied(replica_id)
            if isinstance(operation.change, kind)
        ]

    def deliver(self, replica_id: str, operations: Iterable[Operation]) -> None:
        operations = list(operations)
        self.sent.update(operation.id for operation in operations)
        text = json.dumps([operation_to_json(operation) for operation in operations])
        self.replicas[replica_id].receive(operation_from_json(value) for value in json.loads(text))

    def load_snapshot(self, original: AnyReplica, replica_id: str, user: str) -> AnyReplica:
        text = json.dumps(snapshot_to_json(original.snapshot()))
        return self.new_replica(replica_id, user, snapshot_from_json(json.loads(text)))

    def new_replica(
        self, replica_id: str, user: str, snapshot: Snapshot | None = None
    ) -> AnyReplica:
        if replica_id[0] in self.typescript_ids:
            return TypeScriptReplica(replica_id, user, snapshot)
        return (
            Replica(replica_id, user) if snapshot is None else Replica(replica_id, user, snapshot)
        )

    def teardown(self) -> None:
        # This one makes no changes, so it sees every operation in a random order.
        self.replicas["d"] = self.new_replica("d", "f00d")
        for replica_id in self.replicas:
            duplicates = self.random.choices(self.operations, k=len(self.operations) // 2)
            order = [*self.operations, *duplicates]
            self.random.shuffle(order)
            self.deliver(replica_id, order)

        reader = self.replicas["d"]
        assert len(reader.missing_from({})) == len(self.operations)
        assert sorted(self.shown_days("d")) == sorted(undeleted_days(self.operations))
        shown = self.layout("d")
        expected = expected_stops(self.operations)
        assert {day: set(stops) for day, stops in shown.items()} == expected
        assert all(len(stops) == len(expected[day]) for day, stops in shown.items())
        assert_expected_money(reader.trip(), self.operations)
        for replica in self.replicas.values():
            assert replica.trip() == reader.trip()
            assert replica.deleted() == reader.deleted()
            assert replica.version_vector() == reader.version_vector()
            assert replica.missing_from(reader.version_vector()) == []
            # Each kept the operations that still matter, whatever it saw or started from.
            kept, expected_kept = replica.snapshot(), reader.snapshot()
            assert in_order([*kept.operations]) == in_order([*expected_kept.operations])
            assert kept.latest_timestamp == expected_kept.latest_timestamp
        assert self.load_snapshot(reader, "e", "f00d").trip() == reader.trip()


class CrossLanguageMachine(ConvergenceMachine):
    # The user with two replicas has one in each language.
    typescript_ids = "bce"

    def __init__(self) -> None:
        call_typescript("", "reset")
        super().__init__()


SETTINGS = settings(
    max_examples=int(os.environ.get("WAYPOINT_CONVERGENCE_RUNS", QUICK_RUNS)),
    deadline=None,
    # Hypothesis repeats the same runs when it detects CI. New ones there can find new bugs.
    derandomize=False,
    print_blob=True,
)

TestConvergence = ConvergenceMachine.TestCase
TestConvergence.settings = SETTINGS
TestCrossLanguageConvergence = CrossLanguageMachine.TestCase
TestCrossLanguageConvergence.settings = SETTINGS
