"""What the chaos tests break, and how it works again afterwards."""

import asyncio
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Literal

from .stack import Direction, Route, Service, Stack

DIRECTIONS: Sequence[Direction] = ("upstream", "downstream")
ROUTES: Sequence[Route] = ("members", "postgres", "redis")
# Added in each direction, so a round trip takes twice as long.
LATENCY_MS: Mapping[Route, int] = {"members": 200, "postgres": 10, "redis": 500}
# A request to a server crosses each of these routes both ways, with half as much at the least.
MIN_SLOW_ANSWER_SECONDS = (LATENCY_MS["members"] + LATENCY_MS["redis"]) / 1000
# Often enough to interrupt what is being stored, and rarely enough for members to come back.
SECONDS_BETWEEN_CUTS: Mapping[Route, float] = {"members": 2, "postgres": 0.3, "redis": 0.5}

type Sign = Literal["lost connections", "lost messages", "slow answers"]
"""What shows that a fault struck: members lost connections, servers logged that messages to each
other got lost, or members waited longer for an answer."""


@dataclass(frozen=True)
class Fault:
    # For the report.
    description: str
    # Broken while this is open.
    strike: Callable[[Stack], AbstractAsyncContextManager[None]]
    # Without it, the fault did not strike and the run shows nothing.
    sign: Sign


@dataclass(frozen=True)
class Scenario:
    name: str
    faults: Sequence[Fault]


@asynccontextmanager
async def _killed_server(stack: Stack) -> AsyncIterator[None]:
    connections = {
        server: await stack.count_connections(server) for server in await stack.containers("server")
    }
    # The proxy picks servers at random, and one without members would prove nothing.
    busiest = max(connections, key=lambda server: connections[server])
    async with _killed(stack, "server", busiest):
        yield


def _killed_only(service: Service) -> Callable[[Stack], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def strike(stack: Stack) -> AsyncIterator[None]:
        [container] = await stack.containers(service)
        async with _killed(stack, service, container):
            yield

    return strike


@asynccontextmanager
async def _killed(stack: Stack, service: Service, container: str) -> AsyncIterator[None]:
    await stack.kill(container)
    yield
    await stack.start(service, container)


@asynccontextmanager
async def _delayed(stack: Stack) -> AsyncIterator[None]:
    for route in ROUTES:
        latency = LATENCY_MS[route]
        for direction in DIRECTIONS:
            await stack.add_toxic(route, "latency", direction, latency=latency, jitter=latency // 2)
    yield
    await stack.repair_network()


def _dropped(
    route: Route, *directions: Direction
) -> Callable[[Stack], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def strike(stack: Stack) -> AsyncIterator[None]:
        for direction in directions:
            # 0 keeps the connections open, until Toxiproxy closes them when this is removed.
            await stack.add_toxic(route, "timeout", direction, timeout=0)
        yield
        await stack.repair_network()

    return strike


def _cut_repeatedly(route: Route) -> Callable[[Stack], AbstractAsyncContextManager[None]]:
    async def cut(stack: Stack) -> None:
        while True:
            await stack.cut(route)
            await asyncio.sleep(SECONDS_BETWEEN_CUTS[route])

    @asynccontextmanager
    async def strike(stack: Stack) -> AsyncIterator[None]:
        cutting = asyncio.create_task(cut(stack))
        try:
            yield
        finally:
            cutting.cancel()
            # Raises what went wrong, if it did not go on until now.
            with suppress(asyncio.CancelledError):
                await cutting
        await stack.repair_network()

    return strike


SCENARIOS: Mapping[str, Scenario] = {
    scenario.name: scenario
    for scenario in (
        Scenario(
            "kill-server",
            [
                Fault(
                    "The server with the most members was killed and started again",
                    _killed_server,
                    "lost connections",
                )
            ],
        ),
        Scenario(
            "restart-postgres",
            [
                Fault(
                    "Postgres was killed and started again",
                    _killed_only("postgres"),
                    "lost connections",
                )
            ],
        ),
        Scenario(
            "restart-redis",
            [Fault("Redis was killed and started again", _killed_only("redis"), "lost messages")],
        ),
        Scenario(
            "latency",
            [
                Fault(
                    "Everything was slow: "
                    + ", ".join(f"{ms} ms each way to {route}" for route, ms in LATENCY_MS.items()),
                    _delayed,
                    "slow answers",
                )
            ],
        ),
        Scenario(
            "drops",
            [
                # The operations are stored, but nobody hears of it.
                Fault(
                    "What servers sent to members was lost",
                    _dropped("members", "downstream"),
                    "lost connections",
                ),
                Fault(
                    "What members sent was lost",
                    _dropped("members", "upstream"),
                    "lost connections",
                ),
                Fault(
                    "Answers of Postgres were lost",
                    _dropped("postgres", "downstream"),
                    "lost connections",
                ),
                Fault(
                    "What servers sent each other was lost",
                    _dropped("redis", *DIRECTIONS),
                    "lost messages",
                ),
            ],
        ),
        Scenario(
            "disconnects",
            [
                Fault(
                    "Members were disconnected again and again",
                    _cut_repeatedly("members"),
                    "lost connections",
                ),
                Fault(
                    "Postgres was disconnected again and again",
                    _cut_repeatedly("postgres"),
                    "lost connections",
                ),
                Fault(
                    "Redis was disconnected again and again",
                    _cut_repeatedly("redis"),
                    "lost messages",
                ),
            ],
        ),
    )
}
