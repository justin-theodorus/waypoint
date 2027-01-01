"""How often someone may ask for something, and how fast they may send operations (ADR 0033)."""

import asyncio
import ipaddress
import logging
import math
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from fastapi import HTTPException, Request, status
from redis.asyncio import Redis
from redis.exceptions import RedisError

from waypoint_server.users import User

# What nobody reaches by hand, and a replica that was offline for a while sends at once.
OPERATIONS_AT_ONCE = 2_000
OPERATIONS_PER_SECOND = 100
# How long someone waits for a Redis that does not answer, before their limits are counted here.
REDIS_TIMEOUT_SECONDS = 0.5
# How long it is then left alone, so that not everyone has to wait.
REDIS_PAUSE_SECONDS = 5
# Someone who waits this long is told so in minutes.
LONG_WAIT_SECONDS = 120

# One home or phone usually gets a whole IPv6 network of this size.
IPV6_NETWORK_BITS = 64

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RateLimit:
    name: str
    count: int
    window_seconds: int
    # What someone is told who is over it, before how long to wait.
    problem: str = "Too many attempts."


async def spend(redis: Redis, limit: RateLimit, who: str) -> None:
    """Count one use of the limit, or refuse the request when none are left."""
    key = f"rate:{limit.name}:{who}"
    async with redis.pipeline(transaction=True) as pipeline:
        pipeline.incr(key)
        pipeline.expire(key, limit.window_seconds, nx=True)
        pipeline.ttl(key)
        used, _, seconds_left = await pipeline.execute()
    if used > limit.count:
        raise _over(limit, seconds_left)


def _over(limit: RateLimit, seconds_left: float) -> HTTPException:
    seconds = max(1, math.ceil(seconds_left))
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        f"{limit.problem} Try again in {_in_words(seconds)}.",
        headers={"Retry-After": str(seconds)},
    )


def _in_words(seconds: int) -> str:
    if seconds >= LONG_WAIT_SECONDS:
        return f"{math.ceil(seconds / 60)} minutes"
    return "1 second" if seconds == 1 else f"{seconds} seconds"


class Allowance:
    """Counted on this server only. Each user may use this many at once.

    They get them back evenly, all of them within the given time.
    """

    def __init__(self, count: int, seconds: float) -> None:
        self._seconds = seconds
        self._seconds_each = seconds / count
        # When each user has everything back. Whoever is not here has all of it.
        self._whole_at: dict[str, float] = {}

    def spend(self, user_id: str, count: int = 1) -> None:
        """Count this, also if it is more than what is left."""
        now = time.monotonic()
        if user_id not in self._whole_at:
            self._whole_at = {each: at for each, at in self._whole_at.items() if at > now}
        whole_at = max(now, self._whole_at.get(user_id, now))
        self._whole_at[user_id] = whole_at + count * self._seconds_each

    def seconds_until_any(self, user_id: str) -> float:
        """How long until the user has any left. 0 if they do."""
        whole_at = self._whole_at.get(user_id, 0)
        return max(0, whole_at - time.monotonic() - self._seconds)


class UserLimits:
    """Limits for each user on all servers together, or on each server while Redis is away."""

    def __init__(self, redis: Redis) -> None:
        self._redis = redis
        self._redis_paused_until = 0.0
        self._here: dict[RateLimit, Allowance] = {}

    async def spend(self, limit: RateLimit, user: User) -> None:
        """Count one use of the limit, or refuse the request when none are left."""
        if time.monotonic() < self._redis_paused_until:
            self._spend_here(limit, user)
            return
        try:
            async with asyncio.timeout(REDIS_TIMEOUT_SECONDS):
                await spend(self._redis, limit, user.id)
        except (RedisError, OSError) as error:
            logger.warning("This server counts requests by itself, without Redis: %r", error)
            self._redis_paused_until = time.monotonic() + REDIS_PAUSE_SECONDS
            self._spend_here(limit, user)

    def _spend_here(self, limit: RateLimit, user: User) -> None:
        allowance = self._here.setdefault(limit, Allowance(limit.count, limit.window_seconds))
        if seconds_left := allowance.seconds_until_any(user.id):
            raise _over(limit, seconds_left)
        allowance.spend(user.id)


class OperationPace:
    """How fast one user may send operations, on all connections to this server together."""

    def __init__(self, allowance: Allowance, user_id: str) -> None:
        self._allowance = allowance
        self._user_id = user_id
        # Held while operations are stored, so that someone with many connections takes up no more
        # of the server than someone with one.
        self.turn = asyncio.Lock()
        self.connection_count = 0

    def seconds_to_wait(self) -> float:
        """How long until the user may send more."""
        return self._allowance.seconds_until_any(self._user_id)

    def note(self, operation_count: int) -> None:
        # A message without any costs time too.
        self._allowance.spend(self._user_id, max(1, operation_count))


class OperationPaces:
    """The pace of each user who is connected to this server."""

    def __init__(self) -> None:
        # Not in Redis. This protects the server, and nobody's operations should have to wait for
        # Redis.
        self._allowance = Allowance(OPERATIONS_AT_ONCE, OPERATIONS_AT_ONCE / OPERATIONS_PER_SECOND)
        self._paces: dict[str, OperationPace] = {}

    @contextmanager
    def of(self, user: User) -> Iterator[OperationPace]:
        pace = self._paces.setdefault(user.id, OperationPace(self._allowance, user.id))
        pace.connection_count += 1
        try:
            yield pace
        finally:
            pace.connection_count -= 1
            if not pace.connection_count:
                del self._paces[user.id]


def client_address(request: Request) -> str:
    """Who to count a request against. Behind a proxy, uvicorn must be told to trust it."""
    host = request.client.host if request.client else ""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        return str(address.ipv4_mapped)
    if address.version == 4:
        return host
    return str(ipaddress.ip_network((address, IPV6_NETWORK_BITS), strict=False))


class ConnectionLimit:
    """Admits this many connections per second, and as many at once after a quiet second."""

    def __init__(self, per_second: int) -> None:
        self._per_second = per_second
        self._left = float(per_second)
        self._counted_at = time.monotonic()

    def admits(self) -> bool:
        """Whether there is room for one more, which this then takes."""
        now = time.monotonic()
        earned = (now - self._counted_at) * self._per_second
        self._left = min(self._per_second, self._left + earned)
        self._counted_at = now
        if self._left < 1:
            return False
        self._left -= 1
        return True
