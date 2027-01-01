"""One scenario: break things while members edit, then check that nothing was lost."""

import asyncio
import time
from random import Random

import httpx
from psycopg import AsyncConnection

from ..simulation.trips import SharedTrip, create_shared_trip, create_signed_in_users
from .checks import count_unexpected_errors, find_problems, read_stored_operations
from .connections import ServerConnections, have_all_ended, read_server_connections
from .faults import MIN_SLOW_ANSWER_SECONDS, Fault, Scenario
from .group import Group
from .report import FaultResult, ScenarioResult, Settings
from .stack import Stack, StackError

# Between faults, so that each strikes members who are connected and editing.
CALM_SECONDS = 3
# Members wait up to 30 seconds between attempts to connect (ADR 0026).
RECOVERY_TIMEOUT_SECONDS = 90
# The longer Postgres was gone, the longer the servers wait before they connect to it again.
RECOVERY_TIMEOUT_PER_FAULT_SECOND = 2
JOIN_TIMEOUT_SECONDS = 30
MAX_MOVES = 50
# One for each connection to Postgres that a server may have kept from before a restart.
MAX_CREATE_RETRIES = 20
LOST_MESSAGES = "other servers get lost"


class ScenarioRun[S: Stack]:
    """One round of a scenario on a trip of its own, so that a long run does not slow down."""

    def __init__(
        self, stack: S, scenario: Scenario[S], round_number: int, settings: Settings
    ) -> None:
        self._stack = stack
        self._scenario = scenario
        self._round_number = round_number
        self._settings = settings
        # So that a round makes the same choices when its scenario runs alone.
        self._rng = Random(f"{settings.seed} {scenario.name} {round_number}")
        self._recovery_timeout = (
            RECOVERY_TIMEOUT_SECONDS + RECOVERY_TIMEOUT_PER_FAULT_SECOND * settings.fault_seconds
        )
        self._group: Group | None = None
        self._faults: list[FaultResult] = []
        self._problems = ["it did not finish, so nothing was checked"]

    def result(self) -> ScenarioResult:
        """What came of it, also if play() did not finish."""
        group = self._group
        return ScenarioResult(
            name=self._scenario.name,
            round_number=self._round_number,
            faults=list(self._faults),
            operations_made=group.made if group else 0,
            operations_made_offline=group.made_offline if group else 0,
            operations_acknowledged=group.acknowledged if group else 0,
            returns=group.returns if group else 0,
            problems=list(self._problems),
        )

    async def play(self) -> None:
        trip = await self._create_trip()
        existing = await read_stored_operations(await self._stack.database_url(), trip.id)
        errors_before = count_unexpected_errors(await self._stack.server_log())
        group = self._group = Group(
            await self._stack.url(), trip, self._settings.changes_per_second, self._rng
        )
        problems: list[str] = []
        async with group.running():
            for fault in self._scenario.faults:
                problems += await self._strike(group, fault)
                if group.problems:
                    break
            if not await group.settled(self._recovery_timeout):
                problems.append("the members did not all get everything in time")
            fresh = await group.read_as_new_replica(JOIN_TIMEOUT_SECONDS)
            records = group.records()

        stored = await read_stored_operations(await self._stack.database_url(), trip.id)
        problems += [*group.problems, *find_problems(existing, stored, records, fresh)]
        if errors := count_unexpected_errors(await self._stack.server_log()) - errors_before:
            problems.append(f"the servers logged {errors} unexpected errors")
        if not group.made_offline:
            problems.append("nobody edited while offline, so this shows less than it should")
        self._problems = problems

    async def _create_trip(self) -> SharedTrip:
        """Try again as a person would, because a server may still fail after a restart."""
        for _ in range(MAX_CREATE_RETRIES):
            try:
                return await self._try_to_create_trip()
            except httpx.HTTPStatusError as error:
                if not error.response.is_server_error:
                    raise
                print(f"  could not create a trip: {error.response.status_code}", flush=True)
        return await self._try_to_create_trip()

    async def _try_to_create_trip(self) -> SharedTrip:
        url, database_url = await self._stack.url(), await self._stack.database_url()
        async with await AsyncConnection.connect(database_url, autocommit=True) as database:
            users = await create_signed_in_users(database, self._settings.members)
            return await create_shared_trip(url, database, users)

    async def _strike(self, group: Group, fault: Fault[S]) -> list[str]:
        """Add the result, and return what is wrong with it."""
        print(f"  {fault.description}", flush=True)
        await asyncio.sleep(CALM_SECONDS)
        await self._use_every_server(group)
        made, lost_connections = group.made, group.lost_connections
        lost_messages = await self._count_lost_messages()
        slowest_answer = 0.0
        to_postgres: ServerConnections = frozenset()
        if fault.sign == "ended connections to Postgres":
            to_postgres = await read_server_connections(await self._stack.database_url())
        struck_at = time.monotonic()
        async with fault.strike(self._stack):
            if fault.sign == "slow answers":
                slowest_answer = await self._stack.seconds_to_answer()
            await asyncio.sleep(self._settings.fault_seconds)
            made_meanwhile = group.made - made
        repaired_at = time.monotonic()
        has_recovered = await group.recovered(self._recovery_timeout)
        recovery_seconds = time.monotonic() - repaired_at
        lost = group.lost_connections - lost_connections
        self._faults.append(
            FaultResult(
                description=fault.description,
                seconds=repaired_at - struck_at,
                operations_made=made_meanwhile,
                recovery_seconds=recovery_seconds if has_recovered else None,
                lost_connections=lost,
            )
        )

        match fault.sign:
            case "lost connections":
                has_struck = lost > 0
            case "ended connections to Postgres":
                has_struck = await have_all_ended(await self._stack.database_url(), to_postgres)
            case "lost messages":
                has_struck = await self._count_lost_messages() > lost_messages
            case "slow answers":
                has_struck = slowest_answer >= MIN_SLOW_ANSWER_SECONDS
        found = {
            "members did not catch up again in time": not has_recovered,
            "nobody edited meanwhile": not made_meanwhile,
            f"there were no {fault.sign}, so it did not strike": not has_struck,
        }
        return [f"{fault.description}: {problem}" for problem, is_so in found.items() if is_so]

    async def _count_lost_messages(self) -> int:
        return (await self._stack.server_log()).count(LOST_MESSAGES)

    async def _use_every_server(self, group: Group) -> None:
        """The proxy picks servers at random, and what goes between servers matters most."""
        servers = await self._stack.containers("server")
        for _ in range(MAX_MOVES):
            if all([await self._stack.count_connections(server) for server in servers]):
                return
            await group.move_someone()
        raise StackError("a server gets no members")
