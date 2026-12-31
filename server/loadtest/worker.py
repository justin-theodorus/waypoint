"""One process of the load generator, with some of the editors.

All processes run on one machine, where they share the monotonic clock. So the time from when one of
them had to make an operation until another one has received it needs no correction.
"""

import asyncio
import gc
import signal
import time
from array import array
from collections import Counter
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from multiprocessing.connection import Connection
from typing import Any

from .arrivals import Arrivals, Author, Closures, Report
from .editor import Editor, Seat
from .load import Load

PROBE_INTERVAL_SECONDS = 0.005
# For everyone to connect. Those who are turned away try again.
READY_TIMEOUT_SECONDS = 60


@dataclass(frozen=True)
class Work:
    sync_url: str
    load: Load
    # Every editor, one row for each trip.
    seats: list[list[Seat]]
    # The trip and the number of the editors that this process plays.
    own: list[tuple[int, int]]
    # How long to wait for what is still on its way after the last operation was due.
    settle_seconds: float


READY = "ready"


def play(work: Work, parent: Connection) -> None:
    """Say READY, get the time to start and answer with a Report, or an error at any point."""
    # The parent ends this process, also after Ctrl+C.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        parent.send(asyncio.run(_play(work, parent)))
    except* Exception as group:
        parent.send(_first_of(group))


def _first_of(group: BaseExceptionGroup[Any]) -> RuntimeError:
    """Without its own type, which might not survive the way to the parent."""
    error: BaseException = group
    while isinstance(error, BaseExceptionGroup):
        error = error.exceptions[0]
    return RuntimeError(f"{type(error).__name__}: {error}")


async def _play(work: Work, parent: Connection) -> Report:
    arrivals = Arrivals({})
    made_late = array("d")
    measured_from = 0.0

    def note_made(due: float, made_at: float) -> None:
        if due >= measured_from:
            made_late.append(made_at - due)

    editors = [
        Editor(work.sync_url, work.seats[trip][number], work.load, arrivals, note_made)
        for trip, number in work.own
    ]
    async with asyncio.TaskGroup() as tasks:
        staying = [tasks.create_task(each.stay_connected()) for each in editors]
        for each in editors:
            try:
                await asyncio.wait_for(each.is_ready.wait(), READY_TIMEOUT_SECONDS)
            except TimeoutError as error:
                raise RuntimeError(f"could not connect: {each.last_failure}") from error
        parent.send(READY)
        start: float = await asyncio.to_thread(parent.recv)
        measured_from = start + work.load.warm_up_seconds
        arrivals.authors.update(_schedule_authors(work, start))
        # A pause to look for garbage would count as latency.
        gc.collect()
        gc.disable()
        lag = array("d")
        probing = tasks.create_task(_probe(measured_from, lag))
        cpu_before = time.process_time()

        async with asyncio.TaskGroup() as editing:
            for each, (trip, number) in zip(editors, work.own, strict=True):
                due = arrivals.authors[work.seats[trip][number].replica_id].due
                editing.create_task(each.edit(due))
        end = start + work.load.total_seconds
        await asyncio.sleep(end - time.monotonic())
        cpu_share = (time.process_time() - cpu_before) / (time.monotonic() - start)
        probing.cancel()

        with suppress(TimeoutError):
            async with asyncio.timeout(work.settle_seconds):
                for each in editors:
                    await each.is_settled.wait()
        for task in staying:
            task.cancel()
    return Report(
        arrivals=arrivals,
        closures=sum((each.closures for each in editors), Closures()),
        acknowledged={
            work.seats[trip][number].replica_id: each.acknowledged
            for each, (trip, number) in zip(editors, work.own, strict=True)
        },
        made_late=made_late,
        lag=lag,
        kinds=sum((each.kinds for each in editors), Counter()),
        cpu_share=cpu_share,
    )


def _schedule_authors(work: Work, start: float) -> dict[str, Author]:
    """Every editor whose operations this process receives, or makes."""
    authors = {}
    for trip in {trip for trip, _ in work.own}:
        for number, seat in enumerate(work.seats[trip]):
            offsets = work.load.schedule(trip, number)
            first_measured = sum(offset < work.load.warm_up_seconds for offset in offsets)
            due = [start + offset for offset in offsets]
            authors[seat.replica_id] = Author(due, first_measured)
    return authors


async def _probe(start: float, lag: "array[float]") -> None:
    """Note how late this process gets to something that is due every few milliseconds."""
    due = start
    while True:
        await asyncio.sleep(due - time.monotonic())
        now = time.monotonic()
        # Also what came due while it was busy, so that a long pause counts for all of its time.
        while due <= now:
            lag.append(now - due)
            due += PROBE_INTERVAL_SECONDS


def share_out(load: Load, workers: int) -> Sequence[list[tuple[int, int]]]:
    """Which editors each process plays. Those of a trip are spread over all of them."""
    everyone = [
        (trip, editor) for trip in range(load.trips) for editor in range(load.editors_per_trip)
    ]
    return [share for worker in range(workers) if (share := everyone[worker::workers])]
