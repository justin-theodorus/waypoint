"""The report of a run, as Markdown."""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

from waypoint_server.rooms import MAX_WAITING_LENGTH

from .planning import MIX
from .results import TARGET_SECONDS, Percentiles, Result
from .search import Limit
from .storage import Storage

TARGET = f"{TARGET_SECONDS * 1000:.0f} ms"
STEP_COLUMNS = (
    *("Operations/s", "p50", "p95", "p99", "p99 to each member", "Missing"),
    *("Closed", "No answer", "Cut off"),
    *("Generator late", "Generator CPU", "Processors used", "Result"),
)
HOW_TO_READ = f"""\
- **Latency** runs from when an operation was due, by a schedule fixed before the run, until the \
last of the other members received it. One that waits because a server is slow is late from the \
time it was due. p99 to each member counts every member on its own instead.
- **Missing** operations did not reach a member before the run ended. They count as infinitely slow.
- **Closed** connections were ended by a server, mostly because too much was waiting for the \
member. **No answer** ones did not answer a ping and took nothing for 20 seconds. **Cut off** ones \
ended without a word, for example because the server or the proxy was gone. Members come \
back after up to 2 seconds.
- **Generator late** is how long the load generator took to get to what was due, at the 99th \
percentile, for sending and receiving together. If a run misses the target of {TARGET} and would \
not without this, or if a process of the generator used over 90% of a processor, the result says \
that the generator was too slow. It then says nothing about the servers.
- **Editors** are real connections with valid operations, but they merge only their own and build \
on their own stops. They make one operation at a time. The first ones mostly add things.
- **The limit**: a load over the target is tried again, and counts as over it if two of up to \
three tries are. Every try is in the table.
"""


@dataclass
class Search:
    # What is added, such as "editors on one trip".
    what: str
    note: str
    results: list[tuple[int, Result]] = field(default_factory=list)
    # None until it is found.
    limit: Limit | None = None


@dataclass
class Findings:
    """What is known so far. The parts that were left out or not reached stay empty."""

    # What it ran on and with, by name.
    settings: dict[str, str]
    headline: Result | None = None
    searches: list[Search] = field(default_factory=list)
    storage: list[Storage] = field(default_factory=list)
    # Connections that the servers say they closed because the replica read too slowly.
    slow_readers: int | None = None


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
            f"What they did, with the warm-up: {_list_kinds(headline.kinds)}.",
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
            f"The servers closed {findings.slow_readers} connections because more than "
            f"{MAX_WAITING_LENGTH / 1024**2:g} MiB was "
            "waiting for the member.",
        ]
    return "\n\n".join([*parts, "## How to read this", HOW_TO_READ])


def _conclude(limit: Limit | None, what: str) -> str:
    if limit is None:
        return "The test failed before the limit was found."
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
        str(result.closures.unresponsive),
        str(result.closures.cut_off),
        _milliseconds(result.made_late + result.lag),
        f"{result.generator_cpu_share:.0%}",
        ", ".join(f"{name} {used:.2f}" for name, used in result.cpus.items()) or "unknown",
        str(result.verdict),
    )


def _describe_storage(storage: Sequence[Storage]) -> list[str]:
    return [
        "Four people plan this trip and get all of each other's operations. "
        f"The mix: {', '.join(f'{share}% {kind}' for kind, share in MIX.items())}.",
        "Sizes are bytes of JSON text, in the form in which a replica gets them when it opens the "
        "trip. On disk means as Postgres keeps them, compressed where it does that, without "
        "indexes.",
        _table(
            (
                *("Operations", "Their size", "Per operation", "In the snapshot"),
                *("Snapshot size", "Share of the operations"),
                *("Operations on disk", "Snapshot on disk"),
            ),
            [
                (
                    f"{each.operations:,}",
                    f"{each.operation_bytes:,}",
                    f"{each.operation_bytes / each.operations:.0f}",
                    f"{each.snapshot_operations:,} operations",
                    f"{each.snapshot_bytes:,}",
                    f"{each.snapshot_bytes / each.operation_bytes:.0%}",
                    f"{each.operation_disk_bytes:,}",
                    f"{each.snapshot_disk_bytes:,}",
                )
                for each in storage
            ],
        ),
    ]


def _list_kinds(kinds: Mapping[str, int]) -> str:
    total = sum(kinds.values())
    return ", ".join(f"{count / total:.0%} {kind}" for kind, count in kinds.items())


def _percentiles(values: Percentiles) -> tuple[str, str, str]:
    return _milliseconds(values.p50), _milliseconds(values.p95), _milliseconds(values.p99)


def _milliseconds(seconds: float) -> str:
    return "never" if math.isinf(seconds) else f"{seconds * 1000:,.1f} ms"


def _table(header: Sequence[str], rows: Sequence[Sequence[str]]) -> str:
    lines = [header, ["---"] * len(header), *rows]
    return "\n".join(f"| {' | '.join(line)} |" for line in lines)
