"""The fast path between sync servers (ADR 0007)."""

import asyncio
import json
import logging
from collections.abc import Callable, Mapping
from typing import Any
from uuid import uuid4

from redis.asyncio import Redis
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff
from redis.exceptions import RedisError

CHANNEL = "waypoint:servers"
MAX_WAITING_MESSAGES = 1_000
TIMEOUT_SECONDS = 2
RECONNECT_DELAY_SECONDS = 1

logger = logging.getLogger(__name__)


class ServerLink:
    """Sends messages to every other server through Redis pub/sub.

    Any of them may get lost, so whoever uses this must notice that in another way.
    """

    def __init__(self, redis_url: str) -> None:
        # Not the client for rate limits, which tries a command again for much longer.
        self._redis = Redis.from_url(
            redis_url, retry=Retry(NoBackoff(), 0), socket_timeout=TIMEOUT_SECONDS
        )
        self._server_id = uuid4().hex
        self._waiting = asyncio.Queue[str](MAX_WAITING_MESSAGES)
        # Whether messages get through in each direction, once that is known.
        self._gets_through: dict[str, bool] = {}

    def send(self, message: Mapping[str, object]) -> None:
        try:
            self._waiting.put_nowait(json.dumps({**message, "server": self._server_id}))
        except asyncio.QueueFull:
            self._note("to", "too many are waiting")

    async def send_waiting(self) -> None:
        """Send what is waiting, until cancelled."""
        while True:
            messages = [await self._waiting.get()]
            while not self._waiting.empty():
                messages.append(self._waiting.get_nowait())
            try:
                async with self._redis.pipeline(transaction=False) as pipeline:
                    for message in messages:
                        pipeline.publish(CHANNEL, message)
                    await pipeline.execute()
            except (RedisError, OSError) as error:
                self._note("to", repr(error))
            else:
                self._note("to")

    async def receive(self, handle: Callable[[Mapping[str, Any]], None]) -> None:
        """Hand over every message from other servers, until cancelled."""
        while True:
            try:
                async with self._redis.pubsub() as subscription:
                    await subscription.subscribe(CHANNEL)
                    async for received in subscription.listen():
                        if received["type"] == "message":
                            self._read(received["data"], handle)
                        else:
                            self._note("from")
            except (RedisError, OSError) as error:
                self._note("from", repr(error))
            await asyncio.sleep(RECONNECT_DELAY_SECONDS)

    def _read(self, data: bytes, handle: Callable[[Mapping[str, Any]], None]) -> None:
        try:
            message = json.loads(data)
            if message["server"] != self._server_id:
                handle(message)
        except (ValueError, KeyError, TypeError, RecursionError) as error:
            # A server of another version may send it during an update.
            logger.warning("Ignored a message from another server: %r", error)

    def _note(self, direction: str, problem: str | None = None) -> None:
        """Log only what changed, because every operation comes through here."""
        gets_through = problem is None
        if self._gets_through.get(direction) == gets_through:
            return
        self._gets_through[direction] = gets_through
        if gets_through:
            logger.info("Messages %s other servers get through", direction)
        else:
            logger.warning("Messages %s other servers get lost: %s", direction, problem)

    async def close(self) -> None:
        await self._redis.aclose()
