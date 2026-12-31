"""When each operation was due, and how long it took from then until it reached each member."""

import math
from array import array
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field


@dataclass
class Author:
    """The operations of one editor, as they reach some or all of the other members."""

    # When each is due, by the monotonic clock. The first has sequence number 1.
    due: list[float]
    # The first one that counts, after the warm-up.
    first_measured: int
    # How many members each has reached, and how long the last of them waited.
    reached: "array[int]" = field(init=False)
    slowest: "array[float]" = field(init=False)

    def __post_init__(self) -> None:
        self.reached = array("l", bytes(array("l").itemsize * len(self.due)))
        self.slowest = array("d", bytes(array("d").itemsize * len(self.due)))


@dataclass
class Arrivals:
    """What the members of one process received."""

    # By replica ID.
    authors: dict[str, Author]
    # From due to received, for each measured operation and each member that got it.
    latencies: "array[float]" = field(default_factory=lambda: array("d"))

    def note(self, replica_id: str, seq: int, received_at: float) -> None:
        author = self.authors[replica_id]
        index = seq - 1
        latency = received_at - author.due[index]
        author.reached[index] += 1
        author.slowest[index] = max(author.slowest[index], latency)
        if index >= author.first_measured:
            self.latencies.append(latency)


class Received:
    """Which operations one member has, as its version vector and those that came too early."""

    def __init__(self, arrivals: Arrivals, own_replica_id: str) -> None:
        self._arrivals = arrivals
        self._own = own_replica_id
        self.version_vector: dict[str, int] = {}
        self._early: dict[str, set[int]] = {}
        self.from_others = 0

    def take(self, replica_id: str, seq: int, received_at: float) -> None:
        last = self.version_vector.get(replica_id, 0)
        early = self._early.setdefault(replica_id, set())
        if seq <= last or seq in early:
            return
        early.add(seq)
        while last + 1 in early:
            last += 1
            early.remove(last)
        if last:
            self.version_vector[replica_id] = last
        # The trip was created by a replica that is not part of the load.
        if replica_id != self._own and replica_id in self._arrivals.authors:
            self.from_others += 1
            self._arrivals.note(replica_id, seq, received_at)

    def take_covered(self, version_vector: Mapping[str, int], received_at: float) -> None:
        """Take everything that a snapshot covers."""
        for replica_id, last in version_vector.items():
            for seq in range(self.version_vector.get(replica_id, 0) + 1, last + 1):
                self.take(replica_id, seq, received_at)

    def made(self, seq: int) -> None:
        self.version_vector[self._own] = seq


@dataclass
class Closures:
    """Connections that ended before the run did, by what the member could see of it."""

    # The server said goodbye, mostly because too much was waiting for the member.
    closed: int = 0
    # The server had no answer to a ping for 20 seconds, in which the member took nothing either.
    unresponsive: int = 0
    # The connection was gone without a word.
    cut_off: int = 0

    def __add__(self, other: "Closures") -> "Closures":
        return Closures(
            self.closed + other.closed,
            self.unresponsive + other.unresponsive,
            self.cut_off + other.cut_off,
        )


@dataclass
class Report:
    """What one process measured."""

    arrivals: Arrivals
    closures: Closures
    # The last sequence number acknowledged for each replica.
    acknowledged: dict[str, int]
    # How long after it was due the process made each measured operation.
    made_late: "array[float]"
    # How long after it was due the process got to do anything at all, every few milliseconds. All
    # processes note this for the same moments.
    lag: "array[float]"
    # How many changes of each kind it made.
    kinds: Counter[str]
    cpu_share: float


def merge(reports: Sequence[Report], others: int) -> tuple[list[float], list[float]]:
    """How long each measured operation took to reach each of the other members, and all of them.

    Both are sorted, and one that did not arrive took forever.
    """
    each = array("d")
    reached = Counter[tuple[str, int]]()
    slowest = defaultdict[tuple[str, int], float](float)
    for report in reports:
        each.extend(report.arrivals.latencies)
        for replica_id, author in report.arrivals.authors.items():
            for index in range(author.first_measured, len(author.due)):
                reached[replica_id, index] += author.reached[index]
                slowest[replica_id, index] = max(slowest[replica_id, index], author.slowest[index])
    missing = [math.inf] * (others * len(slowest) - len(each))
    everyone = [latency if reached[key] == others else math.inf for key, latency in slowest.items()]
    return sorted([*each, *missing]), sorted(everyone)
