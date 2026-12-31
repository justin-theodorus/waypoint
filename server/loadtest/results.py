"""What a run says about the servers, and whether it says anything about them at all."""

import math
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum

from .arrivals import Closures, Report, merge
from .load import Load

TARGET_SECONDS = 0.2
# Of one processor. Above this, a process has hardly any time left to be on time.
BUSY_CPU_SHARE = 0.9


class Verdict(StrEnum):
    WITHIN = "within target"
    BEYOND = "over target"
    # Over the target, but the load generator may be the reason.
    GENERATOR = "load generator too slow"


@dataclass(frozen=True)
class Percentiles:
    """In seconds. Infinite if the operation in question did not arrive."""

    p50: float
    p95: float
    p99: float

    @classmethod
    def of(cls, ordered: Sequence[float]) -> "Percentiles":
        return cls(*(percentile(ordered, share) for share in (0.5, 0.95, 0.99)))


@dataclass(frozen=True)
class Result:
    load: Load
    # From when an operation was due until the last of the other members had it, and until each.
    everyone: Percentiles
    each: Percentiles
    operations: int
    deliveries: int
    # Deliveries that did not come before the run ended.
    missing: int
    closures: Closures
    # How late the load generator made operations, and got to do anything, at the 99th percentile.
    made_late: float
    lag: float
    generator_cpu_share: float
    # How many changes of each kind were made, also in the warm-up.
    kinds: dict[str, int]
    # Processors that each container used on average, by its name.
    cpus: dict[str, float]

    @property
    def verdict(self) -> Verdict:
        if self.everyone.p99 <= TARGET_SECONDS:
            return Verdict.WITHIN
        own_delay = self.made_late + self.lag
        is_busy = self.generator_cpu_share > BUSY_CPU_SHARE
        if is_busy or self.everyone.p99 - own_delay <= TARGET_SECONDS:
            return Verdict.GENERATOR
        return Verdict.BEYOND


def summarize(load: Load, reports: Sequence[Report], cpus: dict[str, float]) -> Result:
    made_late = [late for report in reports for late in report.made_late]
    # Of the slowest process at each moment, because an operation has to reach the members of all.
    lag = map(max, zip(*(report.lag for report in reports), strict=False))
    each, everyone = merge(reports, load.editors_per_trip - 1)
    return Result(
        load=load,
        everyone=Percentiles.of(everyone),
        each=Percentiles.of(each),
        operations=len(everyone),
        deliveries=len(each),
        missing=sum(math.isinf(latency) for latency in each),
        closures=sum((report.closures for report in reports), Closures()),
        made_late=percentile(sorted(made_late), 0.99),
        lag=percentile(sorted(lag), 0.99),
        generator_cpu_share=max(report.cpu_share for report in reports),
        kinds=dict(sum((report.kinds for report in reports), Counter[str]()).most_common()),
        cpus=cpus,
    )


def percentile(ordered: Sequence[float], share: float) -> float:
    """The smallest value that at least this share of them does not exceed."""
    return ordered[max(0, math.ceil(share * len(ordered)) - 1)]
