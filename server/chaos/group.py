"""Simulated members on one trip who edit all the time, while some of them come and go."""

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, suppress
from random import Random

from waypoint_core import Trip

from ..simulation.edits import RandomEdits
from ..simulation.member import Member, MemberError
from ..simulation.trips import SharedTrip
from .checks import MemberRecord

# Every third member loses the network now and then.
MEMBERS_PER_TRAVELLER = 3
ONLINE_SECONDS = (1, 4)
OFFLINE_SECONDS = (2, 6)
POLL_SECONDS = 0.05

logger = logging.getLogger(__name__)


class Group:
    """Everyone is active while running() is open, until settled() is called."""

    def __init__(self, url: str, trip: SharedTrip, edits_per_second: float, rng: Random) -> None:
        self._url = url
        self._trip = trip
        self._edits_per_second = edits_per_second
        self._rng = rng
        self._members = [
            Member(url, account, trip.id, Random(rng.random())) for account in trip.accounts
        ]
        self._is_done = asyncio.Event()
        self.problems: list[str] = []
        self.made_offline = 0
        self.returns = 0

    @property
    def made(self) -> int:
        return sum(len(member.made) for member in self._members)

    @property
    def acknowledged(self) -> int:
        return sum(member.acknowledged_count for member in self._members)

    @property
    def lost_connections(self) -> int:
        """How many, other than by going offline."""
        return sum(member.lost_connections for member in self._members)

    def records(self) -> list[MemberRecord]:
        return [
            MemberRecord(f"member {number}", each.made, each.acknowledged, each.replica.trip())
            for number, each in enumerate(self._members, 1)
        ]

    async def move_someone(self) -> None:
        """Have a member connect again, perhaps to another server."""
        member = self._rng.choice([each for each in self._members if each.is_online])
        member.go_offline()
        member.go_online()
        await self.recovered(OFFLINE_SECONDS[1])

    async def recovered(self, timeout_seconds: float) -> bool:
        """Until every member who is online has caught up, and has sent what is pending now."""
        made = [(member, len(member.made)) for member in self._members]
        return await self._until(
            lambda: all(
                not member.is_online
                or (member.is_caught_up and member.acknowledged_count >= made_count)
                for member, made_count in made
            ),
            timeout_seconds,
        )

    async def settled(self, timeout_seconds: float) -> bool:
        """Stop editing, bring everyone back, and wait until they all have everything."""
        self._is_done.set()
        return await self._until(
            lambda: (
                all(member.is_online and not member.pending for member in self._members)
                and len(
                    {frozenset(each.replica.version_vector().items()) for each in self._members}
                )
                == 1
            ),
            timeout_seconds,
        )

    async def read_as_new_replica(self, timeout_seconds: float) -> Trip | None:
        """The trip as someone reads it who opens it for the first time."""
        newcomer = Member(self._url, self._trip.accounts[0], self._trip.id)
        joining = asyncio.create_task(self._sync("a new replica", newcomer))
        try:
            has_joined = await self._until(lambda: newcomer.is_caught_up, timeout_seconds)
            return newcomer.replica.trip() if has_joined else None
        finally:
            joining.cancel()

    async def _until(self, is_so: Callable[[], bool], timeout_seconds: float) -> bool:
        """Whether this came true in time. A member who had to stop never comes back."""
        deadline = time.monotonic() + timeout_seconds
        while not self.problems and time.monotonic() < deadline:
            if is_so():
                return True
            await asyncio.sleep(POLL_SECONDS)
        return False

    async def _sync(self, name: str, member: Member) -> None:
        try:
            await member.run()
        except MemberError as error:
            self.problems.append(f"{name}: {error}")
        except Exception as error:
            # Such as an operation that the core cannot read.
            logger.exception("%s could not go on", name)
            self.problems.append(f"{name}: {error!r}")

    async def _edit(self, member: Member) -> None:
        change = RandomEdits(Random(self._rng.random()))
        while not await self._is_done_within(self._rng.expovariate(self._edits_per_second)):
            self.made_offline += not member.is_online
            await member.edit(change)

    async def _come_and_go(self, member: Member) -> None:
        while not await self._is_done_within(self._rng.uniform(*ONLINE_SECONDS)):
            member.go_offline()
            await self._is_done_within(self._rng.uniform(*OFFLINE_SECONDS))
            member.go_online()
            self.returns += 1

    async def _is_done_within(self, seconds: float) -> bool:
        with suppress(TimeoutError):
            async with asyncio.timeout(seconds):
                await self._is_done.wait()
        return self._is_done.is_set()

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        async with asyncio.TaskGroup() as tasks:
            background = [
                *(
                    tasks.create_task(self._sync(f"member {number}", member))
                    for number, member in enumerate(self._members, 1)
                ),
                *(tasks.create_task(self._edit(member)) for member in self._members),
                *(
                    tasks.create_task(self._come_and_go(member))
                    for member in self._members[::MEMBERS_PER_TRAVELLER]
                ),
            ]
            yield
            for task in background:
                task.cancel()
