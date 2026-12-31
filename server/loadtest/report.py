"""The report of a run, as Markdown."""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from .planning import MIX
from .results import TARGET_SECONDS, Percentiles, Result
from .search import Limit
from .storage import Storage

TARGET = f"{TARGET_SECONDS * 1000:.0f} ms"
STEP_COLUMNS = (
    *("Operations/s", "p50", "p95", "p99", "p99 to each member", "Missing", "Closed", "Cut off"),
    *("Generator late", "Generator CPU", "Processors used", "Result"),
)
HOW_TO_READ = f"""\
- **Latency** runs from when an operation was due, by a schedule fixed before the run, until the \
last of the other members received it. One that waits because a server is slow is late from the \
time it was due. p99 to each member counts every member on its own instead.
- **Missing** operations did not reach a member before the run ended. They count as infinitely slow.
- **Closed** connections were ended by a server, mostly because too much was waiting for the \
member. **Cut off** ones ended without a word. Members come back after up to 2 seconds.
- **Generator late** is how long the load generator took to get to what was due, at the 99th \
percentile, for sending and receiving together. If a run misses the target of {TARGET} and would \
not without this, or if a process of the generator used over 90% of a processor, the result says \
that the generator was too slow. It then says nothing about the servers.
- **Editors** are real connections with valid operations, but they merge only their own. They make \
one operation at a time: {", ".join(f"{share}% {kind}" for kind, share in MIX.items())}.
"""


@dataclass(frozen=True)
class Search:
    # What is added, such as "editors on one trip".
    what: str
    note: str
    results: list[tuple[int, Result]]
    limit: Limit


@dataclass(frozen=True)
class Findings:
    # What it ran on and with, by name.
    settings: Mapping[str, str]
    headline: Result | None
    searches: list[Search]
    storage: list[Storage]
    # Connections that the servers say they closed because the replica read too slowly.
    slow_readers: int | None


def write_report(findings: Findings) -> str:
    parts = [
        "# Load test",
        _table(("Setting", "Value"), list(findings.settings.items())),
    ]
    if headline := findings.headline:
        load = headline.load
        parts += [
            f"## {load.editors_per_trip} editors on one trip",
            f"Operations per second of each editor: {load.rate:g}, for {load.seconds:g} seconds. "
            f"That is {headline.operations} in all. An operation reached",
            _table(
                ("", "p50", "p95", "p99"),
                [
                    ("every other member after", *_percentiles(headline.everyone)),
                    ("each other member after", *_percentiles(headline.each)),
                ],
            ),
            f"p99 to every member is {headline.verdict}, which is {TARGET}.",
            _table(STEP_COLUMNS, [_describe(headline)]),
        ]
    for search in findings.searches:
        parts += [
            f"## More {search.what}",
            search.note,
            _table(
                (search.what.capitalize(), *STEP_COLUMNS),
                [(str(size), *_describe(result)) for size, result in search.results],
            ),
            f"**{_conclude(search.limit, search.what)}**",
        ]
    if findings.storage:
        parts += ["## What a trip stores", *_describe_storage(findings.storage)]
    if findings.slow_readers is not None:
        parts += [
            "## Slow connections",
            f"The servers closed {findings.slow_readers} connections because more than 1 MiB was "
            "waiting for the member.",
        ]
    return "\n\n".join([*parts, "## How to read this", HOW_TO_READ])


def _conclude(limit: Limit, what: str) -> str:
    if limit.generator_failed_at is not None:
        ended = f"The load generator was too slow for {limit.generator_failed_at} {what}"
        if limit.within is None:
            return f"{ended}, so this run did not find the limit of the servers."
        return f"{ended}, so the limit of the servers is not known. It is at least {limit.within}."
    if limit.within is None:
        return f"Even {limit.beyond} {what} missed the target of {TARGET}."
    if limit.beyond is None:
        return f"The limit was not reached. {limit.within} {what} were the most that were tried."
    return (
        f"p99 passes {TARGET} between {limit.within} and {limit.beyond} {what}. "
        f"The limit is {limit.within}."
    )


def _describe(result: Result) -> tuple[str, ...]:
    load = result.load
    return (
        f"{load.editors * load.rate:g}",
        *_percentiles(result.everyone),
        _milliseconds(result.each.p99),
        str(result.missing),
        str(result.closures.closed),
        str(result.closures.cut_off),
        _milliseconds(result.made_late + result.lag),
        f"{result.generator_cpu_share:.0%}",
        ", ".join(f"{name} {used:.2f}" for name, used in result.cpus.items()) or "unknown",
        str(result.verdict),
    )


def _describe_storage(storage: Sequence[Storage]) -> list[str]:
    return [
        "Bytes of JSON text, in the form in which a replica gets them when it opens the trip. The "
        "last column is the snapshot as Postgres keeps it, compressed.",
        _table(
            (
                *("Operations", "Their size", "Per operation", "In the snapshot"),
                *("Snapshot size", "Share of the operations", "Snapshot on disk"),
            ),
            [
                (
                    f"{each.operations:,}",
                    f"{each.operation_bytes:,}",
                    f"{each.operation_bytes / each.operations:.0f}",
                    f"{each.snapshot_operations:,} operations",
                    f"{each.snapshot_bytes:,}",
                    f"{each.snapshot_bytes / each.operation_bytes:.0%}",
                    f"{each.snapshot_disk_bytes:,}",
                )
                for each in storage
            ],
        ),
    ]


def _percentiles(values: Percentiles) -> tuple[str, str, str]:
    return _milliseconds(values.p50), _milliseconds(values.p95), _milliseconds(values.p99)


def _milliseconds(seconds: float) -> str:
    return "never" if math.isinf(seconds) else f"{seconds * 1000:,.1f} ms"


def _table(header: Sequence[str], rows: Sequence[Sequence[str]]) -> str:
    lines = [header, ["---"] * len(header), *rows]
    return "\n".join(f"| {' | '.join(line)} |" for line in lines)
