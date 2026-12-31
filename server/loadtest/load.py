"""How much load to offer, and when each operation is due."""

from dataclasses import dataclass
from random import Random


@dataclass(frozen=True)
class Load:
    trips: int
    editors_per_trip: int
    # Operations per second that each editor makes.
    rate: float
    # Measured, after the warm-up.
    seconds: float
    warm_up_seconds: float

    @property
    def editors(self) -> int:
        return self.trips * self.editors_per_trip

    @property
    def total_seconds(self) -> float:
        return self.warm_up_seconds + self.seconds

    @property
    def operations_per_editor(self) -> int:
        return round(self.total_seconds * self.rate)

    def schedule(self, trip: int, editor: int) -> list[float]:
        """When each operation of an editor is due, in seconds from the start.

        It is fixed before the run and never waits for a server. Each editor makes one operation in
        every slot of 1 / rate seconds, at a random moment in it, so that some fall together as
        they do between people. The same load always has the same schedule.
        """
        random = Random(f"{trip} {editor}")
        slots = range(self.operations_per_editor)
        return [(slot + random.random()) / self.rate for slot in slots]
