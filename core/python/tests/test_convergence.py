"""Random changes on random replicas, delivered in random orders with duplicates.

A new kind of change needs one more rule here. Everything else applies to it as it is.
"""

import json
import os
from collections.abc import Iterable
from random import Random

from hypothesis import settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, initialize, precondition, rule
from waypoint_core import (
    AddDay,
    DeleteDay,
    Operation,
    OperationId,
    Replica,
    RestoreDay,
    TripField,
    operation_from_json,
    operation_to_json,
)

QUICK_RUNS = 200
REPLICA_IDS = ("a", "b", "c")

replica_ids = st.sampled_from(REPLICA_IDS)
# So few times that clocks often tie, and often run backwards.
times = st.integers(min_value=0, max_value=3)
# Everything a text field accepts: no NUL and no lone surrogates.
texts = st.text(st.characters(exclude_characters="\0", exclude_categories=["Cs"]), max_size=3)
text_fields: st.SearchStrategy[TripField] = st.sampled_from(["name", "destination"])


def with_day_after(
    days: list[OperationId], day: OperationId, after: OperationId | None
) -> list[OperationId]:
    index = 0 if after is None else days.index(after) + 1
    return [*days[:index], day, *days[index:]]


def undeleted_days(operations: list[Operation]) -> set[OperationId]:
    """Worked out from the operations alone, so that a lost or doubled day cannot go unnoticed."""
    ordered = sorted(operations, key=lambda operation: (operation.timestamp, operation.id))
    last_changes = {
        operation.change.day: operation.change
        for operation in ordered
        if isinstance(operation.change, DeleteDay | RestoreDay)
    }
    return {
        operation.id
        for operation in operations
        if isinstance(operation.change, AddDay)
        and not isinstance(last_changes.get(operation.id), DeleteDay)
    }


class ConvergenceMachine(RuleBasedStateMachine):
    def __init__(self) -> None:
        super().__init__()
        self.replicas = {replica_id: Replica(replica_id, "f00d") for replica_id in REPLICA_IDS}
        self.operations: list[Operation] = []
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
        assert self.shown_days(replica_id) == with_day_after(shown, added.id, after)

    @precondition(lambda self: self.replicas_showing_days())
    @rule(now_ms=times, data=st.data())
    def move_day(self, now_ms: int, data: st.DataObject) -> None:
        replica_id = data.draw(st.sampled_from(self.replicas_showing_days()))
        shown = self.shown_days(replica_id)
        day = data.draw(st.sampled_from(shown))
        others = [other for other in shown if other != day]
        after = data.draw(st.sampled_from([None, *others]))
        self.operations.append(self.replicas[replica_id].move_day(day, after=after, now_ms=now_ms))
        assert self.shown_days(replica_id) == with_day_after(others, day, after)

    @precondition(lambda self: self.replicas_showing_days())
    @rule(now_ms=times, data=st.data())
    def delete_day(self, now_ms: int, data: st.DataObject) -> None:
        replica_id = data.draw(st.sampled_from(self.replicas_showing_days()))
        shown = self.shown_days(replica_id)
        day = data.draw(st.sampled_from(shown))
        self.operations.append(self.replicas[replica_id].delete_day(day, now_ms=now_ms))
        assert self.shown_days(replica_id) == [other for other in shown if other != day]

    @precondition(lambda self: self.restorable_days())
    @rule(now_ms=times, data=st.data())
    def restore_day(self, now_ms: int, data: st.DataObject) -> None:
        replica_id, day = data.draw(st.sampled_from(self.restorable_days()))
        shown = self.shown_days(replica_id)
        self.operations.append(self.replicas[replica_id].restore_day(day, now_ms=now_ms))
        restored = self.shown_days(replica_id)
        assert day in restored
        assert [other for other in restored if other != day] == shown

    @precondition(lambda self: self.operations)
    @rule(replica_id=replica_ids, data=st.data())
    def deliver_some(self, replica_id: str, data: st.DataObject) -> None:
        chosen = data.draw(st.lists(st.sampled_from(self.operations), min_size=1, max_size=5))
        self.deliver(replica_id, chosen)

    @rule(sender=replica_ids, receiver=replica_ids)
    def send_missing(self, sender: str, receiver: str) -> None:
        vector = self.replicas[receiver].version_vector()
        self.deliver(receiver, self.replicas[sender].missing_from(vector))

    def set_trip_field(self, replica_id: str, field: TripField, value: str, now_ms: int) -> None:
        replica = self.replicas[replica_id]
        self.operations.append(replica.set_trip_field(field, value, now_ms=now_ms))
        # The replica has seen everything it shows, so its own change must win here.
        assert getattr(replica.trip(), field) == value

    def shown_days(self, replica_id: str) -> list[OperationId]:
        return [day.id for day in self.replicas[replica_id].trip().days]

    def replicas_showing_days(self) -> list[str]:
        return [replica_id for replica_id in self.replicas if self.shown_days(replica_id)]

    def restorable_days(self) -> list[tuple[str, OperationId]]:
        return [
            (replica_id, operation.id)
            for replica_id, replica in self.replicas.items()
            for operation in replica.missing_from({})
            if isinstance(operation.change, AddDay)
            and operation.id not in self.shown_days(replica_id)
        ]

    def deliver(self, replica_id: str, operations: Iterable[Operation]) -> None:
        text = json.dumps([operation_to_json(operation) for operation in operations])
        self.replicas[replica_id].receive(operation_from_json(value) for value in json.loads(text))

    def teardown(self) -> None:
        # This one makes no changes, so it sees every operation in a random order.
        self.replicas["d"] = Replica("d", "f00d")
        for replica_id in self.replicas:
            duplicates = self.random.choices(self.operations, k=len(self.operations) // 2)
            order = [*self.operations, *duplicates]
            self.random.shuffle(order)
            self.deliver(replica_id, order)

        reader = self.replicas["d"]
        assert len(reader.missing_from({})) == len(self.operations)
        assert sorted(self.shown_days("d")) == sorted(undeleted_days(self.operations))
        for replica in self.replicas.values():
            assert replica.trip() == reader.trip()
            assert replica.version_vector() == reader.version_vector()
            assert replica.missing_from(reader.version_vector()) == []


TestConvergence = ConvergenceMachine.TestCase
TestConvergence.settings = settings(
    max_examples=int(os.environ.get("WAYPOINT_CONVERGENCE_RUNS", QUICK_RUNS)),
    deadline=None,
    # Hypothesis repeats the same runs when it detects CI. New ones there can find new bugs.
    derandomize=False,
    print_blob=True,
)
