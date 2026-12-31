"""What the chaos tests break, and how it works again afterwards."""

from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass

from .stack import Direction, Route, Service, Stack

DIRECTIONS: Sequence[Direction] = ("upstream", "downstream")
ROUTES: Sequence[Route] = ("members", "postgres", "redis")
# Added in each direction, so a round trip takes twice as long.
LATENCY_MS: Mapping[Route, int] = {"members": 200, "postgres": 10, "redis": 500}
# How long each connection lasts. Enough to store something, and then lose the answer now and then.
RESET_AFTER_MS: Mapping[Route, int] = {"members": 1_000, "postgres": 100, "redis": 500}


@dataclass(frozen=True)
class Fault:
    # For the report.
    description: str
    # Broken while this is open.
    strike: Callable[[Stack], AbstractAsyncContextManager[None]]
    # Whether members must lose connections, or it did not strike.
    cuts_connections: bool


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
    await stack.remove_toxics()


def _dropped(
    route: Route, *directions: Direction
) -> Callable[[Stack], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def strike(stack: Stack) -> AsyncIterator[None]:
        for direction in directions:
            # 0 keeps the connections open, until Toxiproxy closes them when this is removed.
            await stack.add_toxic(route, "timeout", direction, timeout=0)
        yield
        await stack.remove_toxics()

    return strike


def _reset(route: Route) -> Callable[[Stack], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def strike(stack: Stack) -> AsyncIterator[None]:
        await stack.add_toxic(route, "reset_peer", "downstream", timeout=RESET_AFTER_MS[route])
        yield
        await stack.remove_toxics()

    return strike


SCENARIOS: Mapping[str, Scenario] = {
    scenario.name: scenario
    for scenario in (
        Scenario(
            "kill-server",
            [Fault("The server with the most members was killed", _killed_server, True)],
        ),
        Scenario(
            "restart-postgres",
            [Fault("Postgres was killed and started again", _killed_only("postgres"), True)],
        ),
        Scenario(
            "restart-redis",
            [Fault("Redis was killed and started again", _killed_only("redis"), False)],
        ),
        Scenario(
            "latency",
            [
                Fault(
                    "Everything was slow: "
                    + ", ".join(f"{ms} ms each way to {route}" for route, ms in LATENCY_MS.items()),
                    _delayed,
                    False,
                )
            ],
        ),
        Scenario(
            "drops",
            [
                # The operations are stored, but nobody hears of it.
                Fault(
                    "What servers sent to members was lost", _dropped("members", "downstream"), True
                ),
                Fault("What members sent was lost", _dropped("members", "upstream"), True),
                Fault("Answers of Postgres were lost", _dropped("postgres", "downstream"), True),
                Fault(
                    "What servers sent each other was lost", _dropped("redis", *DIRECTIONS), False
                ),
            ],
        ),
        Scenario(
            "disconnects",
            [
                Fault("Members were disconnected again and again", _reset("members"), True),
                Fault("Postgres was disconnected again and again", _reset("postgres"), True),
                Fault("Redis was disconnected again and again", _reset("redis"), False),
            ],
        ),
    )
}
