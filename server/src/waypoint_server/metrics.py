"""What each server measures, for Prometheus. docs/operating.md says what the metrics mean.

Nothing here may name a user or a trip, also not by ID.
"""

import asyncio
import logging
import math
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from enum import StrEnum

import psycopg
from prometheus_client import Counter, Gauge, Histogram, start_http_server
from psycopg_pool import AsyncConnectionPool

from waypoint_server.history import read_log_size
from waypoint_server.settings import Address

LOG_SIZE_INTERVAL_SECONDS = 5
LOG_SIZE_TIMEOUT_SECONDS = 5
# Not zero, which would look like an empty log.
UNKNOWN_LOG_SIZE = math.nan, math.nan

logger = logging.getLogger(__name__)


class PropagationPath(StrEnum):
    """How operations got from their author's connection to another one."""

    SAME_SERVER = "same_server"
    REDIS = "redis"


class CatchUpReason(StrEnum):
    """Why a replica got operations from Postgres."""

    OPEN = "open"
    RECONNECT = "reconnect"
    # The replica lacked some of what the server said is stored (ADR 0017).
    COMPARISON = "comparison"


ROOMS = Gauge("waypoint_rooms", "Trips that someone has open on this server")
CONNECTIONS = Gauge("waypoint_connections", "Open WebSockets on this server")
RECONNECTS = Counter(
    "waypoint_reconnects", "Times a replica came back to this server after losing a connection"
)
PROPAGATION = Histogram(
    "waypoint_propagation_seconds",
    "Time from reading operations from their author until they are sent to another connection",
    ["path"],
    # Finest around 200 ms, the target for the 99th percentile.
    buckets=(
        *(0.001, 0.0025, 0.005, 0.01, 0.02, 0.03, 0.05, 0.075),
        *(0.1, 0.125, 0.15, 0.175, 0.2, 0.225, 0.25, 0.3, 0.5, 1, 2.5, 5, 10),
    ),
)
CAUGHT_UP_OPERATIONS = Counter(
    "waypoint_caught_up_operations",
    "Operations that replicas lacked and got from Postgres, one by one or in a snapshot",
    ["reason"],
)
LOG_OPERATIONS = Gauge(
    "waypoint_operation_log_operations", "Operations stored in Postgres, of all trips"
)
LOG_BYTES = Gauge(
    "waypoint_operation_log_bytes", "Disk space of the stored operations, with their indexes"
)

# From zero, because a rate cannot show the first increase of a series that appears with it.
for _path in PropagationPath:
    PROPAGATION.labels(_path)
for _reason in CatchUpReason:
    CAUGHT_UP_OPERATIONS.labels(_reason)


@dataclass(frozen=True)
class Propagation:
    """Operations on their way to one connection."""

    path: PropagationPath
    # By the wall clock, the only one that servers share.
    received_at: float

    def note_sent(self) -> None:
        # Another server's clock may be ahead.
        PROPAGATION.labels(self.path).observe(max(0, time.time() - self.received_at))


@asynccontextmanager
async def serve_metrics(
    address: Address | None, postgres: AsyncConnectionPool
) -> AsyncIterator[None]:
    """Serve them at an address of their own, which no proxy passes on, or not at all."""
    if address is None:
        yield
        return
    http_server, thread = start_http_server(address.port, address.host)
    logger.info("Metrics are served at %s:%d", address.host, http_server.server_port)
    measuring = asyncio.create_task(_measure_log_regularly(postgres))
    try:
        yield
    finally:
        measuring.cancel()
        with suppress(asyncio.CancelledError):
            await measuring
        http_server.shutdown()
        http_server.server_close()
        thread.join()


async def _measure_log_regularly(postgres: AsyncConnectionPool) -> None:
    _set_log_size(*UNKNOWN_LOG_SIZE)
    while True:
        try:
            async with asyncio.timeout(LOG_SIZE_TIMEOUT_SECONDS), postgres.connection() as database:
                _set_log_size(*await read_log_size(database))
        except (psycopg.Error, TimeoutError) as error:
            logger.error("Postgres failed while measuring the operation log: %r", error)
            _set_log_size(*UNKNOWN_LOG_SIZE)
        await asyncio.sleep(LOG_SIZE_INTERVAL_SECONDS)


def _set_log_size(operation_count: float, byte_count: float) -> None:
    LOG_OPERATIONS.set(operation_count)
    LOG_BYTES.set(byte_count)
