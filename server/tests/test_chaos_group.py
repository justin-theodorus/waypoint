"""The members of a chaos test, when things go wrong that are not meant to."""

import asyncio
from random import Random

import pytest

from ..chaos.group import Group
from ..chaos.stack import StackError
from ..simulation.member import SignedInUser
from ..simulation.trips import SharedTrip

NOBODY_LISTENS = "http://127.0.0.1:1"


def test_a_failure_of_the_stack_comes_out_as_it_is() -> None:
    """Otherwise the run would end without a report."""

    async def scenario() -> None:
        trip = SharedTrip(
            "0" * 32, [SignedInUser(id="ada0" * 8, email="ada@example.com", session="secret")]
        )
        async with Group(NOBODY_LISTENS, trip, 1, Random(1)).running():
            await asyncio.sleep(0)
            raise StackError("docker is gone")

    with pytest.raises(StackError, match="docker is gone"):
        asyncio.run(scenario())
