"""What the chaos tests break, and how it works again afterwards."""

import asyncio
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Literal

from .cluster import ClusterStack
from .stack import ComposeStack, Direction, Route, Service, Stack

DIRECTIONS: Sequence[Direction] = ("upstream", "downstream")
ROUTES: Sequence[Route] = ("members", "postgres", "redis")
# Added in each direction, so a round trip takes twice as long.
LATENCY_MS: Mapping[Route, int] = {"members": 200, "postgres": 10, "redis": 500}
# A request to a server crosses each of these routes both ways, with half as much at the least.
MIN_SLOW_ANSWER_SECONDS = (LATENCY_MS["members"] + LATENCY_MS["redis"]) / 1000
# Often enough to interrupt what is being stored, and rarely enough for members to come back.
SECONDS_BETWEEN_CUTS: Mapping[Route, float] = {"members": 2, "postgres": 0.3, "redis": 0.5}

type Sign = Literal[
    "lost connections", "ended connections to Postgres", "lost messages", "slow answers"
]
"""What shows that a fault struck: members lost connections, every connection that the servers had
to Postgres ended, servers logged that messages to each other got lost, or members waited longer for
an answer.

Members may lose none when Postgres is away. If a health check finds that first, the server replaces
its connections, and operations only wait (ADR 0029)."""


@dataclass(frozen=True)
class Fault[S: Stack]:
    # For the report.
    description: str
    # Broken while this is open.
    strike: Callable[[S], AbstractAsyncContextManager[None]]
    # Without it, the fault did not strike and the run shows nothing.
    sign: Sign


@dataclass(frozen=True)
class Scenario[S: Stack]:
    name: str
    faults: Sequence[Fault[S]]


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
async def _delayed(stack: ComposeStack) -> AsyncIterator[None]:
    for route in ROUTES:
        latency = LATENCY_MS[route]
        for direction in DIRECTIONS:
            await stack.add_toxic(route, "latency", direction, latency=latency, jitter=latency // 2)
    yield
    await stack.repair_network()


def _dropped(
    route: Route, *directions: Direction
) -> Callable[[ComposeStack], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def strike(stack: ComposeStack) -> AsyncIterator[None]:
        for direction in directions:
            # 0 keeps the connections open, until Toxiproxy closes them when this is removed.
            await stack.add_toxic(route, "timeout", direction, timeout=0)
        yield
        await stack.repair_network()

    return strike


def _cut_repeatedly(
    route: Route,
) -> Callable[[ComposeStack], AbstractAsyncContextManager[None]]:
    async def cut(stack: ComposeStack) -> None:
        while True:
            await stack.cut(route)
            await asyncio.sleep(SECONDS_BETWEEN_CUTS[route])

    @asynccontextmanager
    async def strike(stack: ComposeStack) -> AsyncIterator[None]:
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


@asynccontextmanager
async def _replaced_in_turn(stack: ClusterStack) -> AsyncIterator[None]:
    await stack.restart_servers()
    yield


def _by_name[S: Stack](scenarios: Sequence[Scenario[S]]) -> Mapping[str, Scenario[S]]:
    return {scenario.name: scenario for scenario in scenarios}


KILLS: Sequence[Scenario[Stack]] = (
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
                "ended connections to Postgres",
            )
        ],
    ),
    Scenario(
        "restart-redis",
        [Fault("Redis was killed and started again", _killed_only("redis"), "lost messages")],
    ),
)
CLUSTER_SCENARIOS: Mapping[str, Scenario[ClusterStack]] = _by_name(
    [
        *KILLS,
        Scenario(
            "rolling-restart",
            [
                Fault(
                    "Every server was stopped and replaced, one after another",
                    _replaced_in_turn,
                    "lost connections",
                )
            ],
        ),
    ]
)
SCENARIOS: Mapping[str, Scenario[ComposeStack]] = _by_name(
    [
        *KILLS,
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
                    "ended connections to Postgres",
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
                    "ended connections to Postgres",
                ),
                Fault(
                    "Redis was disconnected again and again",
                    _cut_repeatedly("redis"),
                    "lost messages",
                ),
            ],
        ),
    ]
)
