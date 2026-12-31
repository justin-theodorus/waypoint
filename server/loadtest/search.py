"""Finds how much load the servers can take before the target is missed."""

from collections.abc import Callable
from dataclasses import dataclass

from .results import Verdict

# How far apart the two ends of the answer may be.
PRECISION = 0.1
# A single disturbance can make a load miss the target, so two of up to three tries have to.
MISSES_NEEDED = 2
MAX_TRIES = 3


@dataclass(frozen=True)
class Limit:
    # The most that was within the target, or None if nothing was.
    within: int | None
    # The least that was over it, or None if nothing was.
    beyond: int | None
    # Where the load generator was too slow to tell, which ends the search.
    generator_failed_at: int | None = None


def find_limit(first: int, largest: int, smallest: int, measure: Callable[[int], Verdict]) -> Limit:
    """Double the load until the target is missed, then narrow down where that happens.

    If the first load misses it already, halve it until one does not.
    """
    within: int | None = None
    beyond: int | None = None
    size = first
    while True:
        verdict = _measure_repeatedly(size, measure)
        if verdict is Verdict.GENERATOR:
            return Limit(within, beyond, generator_failed_at=size)
        if verdict is Verdict.WITHIN:
            within = size
        else:
            beyond = size
        if within is None:
            if size == smallest:
                return Limit(None, beyond)
            size = max(smallest, size // 2)
        elif beyond is None:
            if size == largest:
                return Limit(within, None)
            size = min(largest, size * 2)
        elif beyond - within <= max(1, within * PRECISION):
            return Limit(within, beyond)
        else:
            size = (within + beyond) // 2


def _measure_repeatedly(size: int, measure: Callable[[int], Verdict]) -> Verdict:
    first = measure(size)
    if first is not Verdict.BEYOND:
        return first
    verdicts: list[Verdict] = [first]
    while len(verdicts) < MAX_TRIES and verdicts.count(Verdict.BEYOND) < MISSES_NEEDED:
        verdict = measure(size)
        if verdict is Verdict.GENERATOR:
            return verdict
        verdicts.append(verdict)
    is_beyond = verdicts.count(Verdict.BEYOND) >= MISSES_NEEDED
    return Verdict.BEYOND if is_beyond else Verdict.WITHIN
