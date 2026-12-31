"""Puts one load on the servers and measures it."""

import multiprocessing
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from multiprocessing.connection import Connection

from .arrivals import Report
from .containers import Containers
from .load import Load
from .results import Result, summarize
from .trips import Trips
from .worker import READY, Work, play, share_out

START_DELAY_SECONDS = 1
READY_TIMEOUT_SECONDS = 120
STOP_TIMEOUT_SECONDS = 10


class LoadTestError(Exception):
    """The run went wrong, so it says nothing. Being slow is a result and not an error."""


@dataclass(frozen=True)
class Runner:
    url: str
    trips: Trips
    containers: Containers
    workers: int
    settle_seconds: float = 15

    def run(self, load: Load) -> Result:
        """Measure this load on new trips, so that what came before makes no difference."""
        seats = self.trips.create(load.trips, load.editors_per_trip)
        sync_url = f"{self.url.replace('http', 'ws', 1)}/api/sync"
        works = [
            Work(sync_url, load, seats, own, self.settle_seconds)
            for own in share_out(load, self.workers)
        ]
        with _processes(works) as processes:
            for each in processes:
                if _receive(each, READY_TIMEOUT_SECONDS) != READY:
                    raise LoadTestError("a process of the load generator did not start")
            start = time.monotonic() + START_DELAY_SECONDS
            for each in processes:
                each.send(start)
            _sleep_until(start + load.warm_up_seconds)
            before = self.containers.read_cpu()
            _sleep_until(start + load.total_seconds)
            cpus = self.containers.cpus_since(before)
            reports = [
                _read_report(each, self.settle_seconds + STOP_TIMEOUT_SECONDS) for each in processes
            ]
        self._check_stored(reports)
        return summarize(load, reports, cpus)

    def _check_stored(self, reports: list[Report]) -> None:
        acknowledged = {
            replica_id: seq
            for report in reports
            for replica_id, seq in report.acknowledged.items()
            if seq
        }
        stored = self.trips.stored(list(acknowledged))
        lost = sum(seq > stored.get(each, 0) for each, seq in acknowledged.items())
        if lost:
            raise LoadTestError(f"acknowledged operations of {lost} editors are not in Postgres")


@contextmanager
def _processes(works: list[Work]) -> Iterator[list[Connection]]:
    # The same on every system, and without what this process has open.
    context = multiprocessing.get_context("spawn")
    connections, running = [], []
    try:
        for work in works:
            here, there = context.Pipe()
            process = context.Process(target=play, args=(work, there), daemon=True)
            process.start()
            # Only the process has the other end then, so it closes if the process dies.
            there.close()
            connections.append(here)
            running.append(process)
        yield connections
        for process in running:
            process.join(STOP_TIMEOUT_SECONDS)
    finally:
        for process in running:
            process.kill()
        for each in connections:
            each.close()


def _read_report(process: Connection, timeout: float) -> Report:
    report = _receive(process, timeout)
    if not isinstance(report, Report):
        raise LoadTestError("a process of the load generator gave no result")
    return report


def _receive(process: Connection, timeout: float) -> object:
    if not process.poll(timeout):
        raise LoadTestError("a process of the load generator does not answer")
    try:
        message = process.recv()
    except EOFError as error:
        raise LoadTestError("a process of the load generator ended") from error
    if isinstance(message, Exception):
        raise LoadTestError(str(message))
    return message


def _sleep_until(moment: float) -> None:
    time.sleep(max(0, moment - time.monotonic()))
