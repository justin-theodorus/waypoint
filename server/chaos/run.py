"""One scenario: break things while members edit, then check that nothing was lost."""

import asyncio
import time
from random import Random

from ..simulation.trips import create_shared_trip
from .checks import count_unexpected_errors, find_problems, read_stored_operations
from .faults import Fault, Scenario
from .group import Group
from .report import FaultResult, ScenarioResult, Settings
from .stack import Stack, StackError

# Between faults, so that each strikes members who are connected and editing.
CALM_SECONDS = 3
# Members wait up to 30 seconds between attempts to connect (ADR 0026).
RECOVERY_TIMEOUT_SECONDS = 90
JOIN_TIMEOUT_SECONDS = 30
MAX_MOVES = 50


async def run_scenario(
    stack: Stack, scenario: Scenario, settings: Settings, rng: Random
) -> ScenarioResult:
    url = await stack.url()
    trip = await create_shared_trip(url, await stack.database_url(), settings.members)
    existing = await read_stored_operations(await stack.database_url(), trip.id)
    errors_before = count_unexpected_errors(await stack.server_log())
    group = Group(url, trip, settings.changes_per_second, rng)
    faults: list[FaultResult] = []
    problems: list[str] = []

    async with group.running():
        for round_number, fault in _plan(scenario, settings.rounds):
            print(f"  round {round_number}: {fault.description}", flush=True)
            result = await _strike(stack, group, fault, round_number, settings.fault_seconds)
            faults.append(result)
            problems += _problems_with(fault, result)
            if group.problems:
                break
        if not await group.settled(RECOVERY_TIMEOUT_SECONDS):
            problems.append("the members did not all get everything in time")
        fresh = await group.read_as_new_replica(JOIN_TIMEOUT_SECONDS)
        records = group.records()

    stored = await read_stored_operations(await stack.database_url(), trip.id)
    problems += [*group.problems, *find_problems(existing, stored, records, fresh)]
    if errors := count_unexpected_errors(await stack.server_log()) - errors_before:
        problems.append(f"the servers logged {errors} unexpected errors")
    if not group.made_offline:
        problems.append("nobody edited while offline, so this shows less than it should")
    return ScenarioResult(
        name=scenario.name,
        faults=faults,
        operations_made=group.made,
        operations_made_offline=group.made_offline,
        operations_acknowledged=group.acknowledged,
        returns=group.returns,
        problems=problems,
    )


def _plan(scenario: Scenario, rounds: int) -> list[tuple[int, Fault]]:
    return [(number, fault) for number in range(1, rounds + 1) for fault in scenario.faults]


async def _strike(
    stack: Stack, group: Group, fault: Fault, round_number: int, seconds: float
) -> FaultResult:
    await asyncio.sleep(CALM_SECONDS)
    await _use_every_server(stack, group)
    made, lost_connections = group.made, group.lost_connections
    struck_at = time.monotonic()
    async with fault.strike(stack):
        await asyncio.sleep(seconds)
        made_meanwhile = group.made - made
    repaired_at = time.monotonic()
    has_recovered = await group.recovered(RECOVERY_TIMEOUT_SECONDS)
    return FaultResult(
        round_number=round_number,
        description=fault.description,
        seconds=repaired_at - struck_at,
        operations_made=made_meanwhile,
        recovery_seconds=time.monotonic() - repaired_at if has_recovered else None,
        lost_connections=group.lost_connections - lost_connections,
    )


def _problems_with(fault: Fault, result: FaultResult) -> list[str]:
    where = f"round {result.round_number}, {fault.description}"
    problems = []
    if result.recovery_seconds is None:
        problems.append(f"{where}: members did not catch up again in time")
    # Otherwise the scenario would pass without showing anything.
    if not result.operations_made:
        problems.append(f"{where}: nobody edited meanwhile")
    if fault.cuts_connections and not result.lost_connections:
        problems.append(f"{where}: nobody lost a connection, so it did not strike")
    return problems


async def _use_every_server(stack: Stack, group: Group) -> None:
    """The proxy picks servers at random, and what goes between servers matters most."""
    servers = await stack.containers("server")
    for _ in range(MAX_MOVES):
        if all([await stack.count_connections(server) for server in servers]):
            return
        await group.move_someone()
    raise StackError("a server gets no members")
