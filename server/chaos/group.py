"""Simulated members on one trip who edit all the time, while some of them come and go."""

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager, suppress
from random import Random

from waypoint_core import Trip

from ..simulation.changes import RandomChanges
from ..simulation.member import Member, MemberError
from ..simulation.trips import SharedTrip
from .checks import MemberRecord

# Every third member loses the network now and then.
GOES_OFFLINE_EVERY_NTH = 3
ONLINE_SECONDS = (1, 4)
OFFLINE_SECONDS = (2, 6)
MOVE_TIMEOUT_SECONDS = 5
POLL_SECONDS = 0.05

logger = logging.getLogger(__name__)


class Group:
    """Everyone is active while running() is open, until settled() is called."""

    def __init__(self, url: str, trip: SharedTrip, changes_per_second: float, rng: Random) -> None:
        self._url = url
        self._trip = trip
        self._changes_per_second = changes_per_second
        self._rng = rng
        self._members = [Member(url, user, trip.id, Random(rng.random())) for user in trip.users]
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
        await self.recovered(MOVE_TIMEOUT_SECONDS)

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
        newcomer = Member(self._url, self._trip.users[0], self._trip.id)
        joining = asyncio.create_task(self._keep_going("a new replica", newcomer.run()))
        try:
            has_joined = await self._until(lambda: newcomer.is_caught_up, timeout_seconds)
            return newcomer.replica.trip() if has_joined else None
        finally:
            await _cancel(joining)

    async def _until(self, is_so: Callable[[], bool], timeout_seconds: float) -> bool:
        """Whether this came true in time. A member who had to stop never comes back."""
        deadline = time.monotonic() + timeout_seconds
        while not self.problems and time.monotonic() < deadline:
            if is_so():
                return True
            await asyncio.sleep(POLL_SECONDS)
        return False

    async def _keep_going(self, name: str, activity: Awaitable[None]) -> None:
        """Whatever stops this member is a finding, and must not stop the run."""
        try:
            await activity
        except MemberError as error:
            self.problems.append(f"{name}: {error}")
        except Exception as error:
            # Such as an operation that the core cannot read.
            logger.exception("%s could not go on", name)
            self.problems.append(f"{name}: {error!r}")

    async def _edit(self, member: Member, rng: Random) -> None:
        change = RandomChanges(rng)
        while not await self._is_done_within(rng.expovariate(self._changes_per_second)):
            self.made_offline += not member.is_online
            await member.edit(change)

    async def _come_and_go(self, member: Member, rng: Random) -> None:
        while not await self._is_done_within(rng.uniform(*ONLINE_SECONDS)):
            member.go_offline()
            await self._is_done_within(rng.uniform(*OFFLINE_SECONDS))
            member.go_online()
            self.returns += 1

    def _activities(self, index: int, member: Member) -> Sequence[Awaitable[None]]:
        """Each with random choices of its own, or the timing of one would change the others."""
        activities = [member.run(), self._edit(member, Random(self._rng.random()))]
        if index % GOES_OFFLINE_EVERY_NTH == 0:
            activities.append(self._come_and_go(member, Random(self._rng.random())))
        return activities

    async def _is_done_within(self, seconds: float) -> bool:
        with suppress(TimeoutError):
            async with asyncio.timeout(seconds):
                await self._is_done.wait()
        return self._is_done.is_set()

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        tasks = [
            asyncio.create_task(self._keep_going(f"member {index + 1}", activity))
            for index, member in enumerate(self._members)
            for activity in self._activities(index, member)
        ]
        # Not a task group, which would hide what went wrong with the stack in an exception group.
        try:
            yield
        finally:
            await _cancel(*tasks)


async def _cancel(*tasks: asyncio.Task[None]) -> None:
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
