"""The fast path between sync servers (ADR 0007)."""

import asyncio
import json
import logging
from collections.abc import Callable, Mapping, Sequence
from itertools import islice
from typing import Any
from uuid import uuid4

from opentelemetry.trace import Span, SpanKind
from redis.asyncio import Redis
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff
from redis.exceptions import RedisError

from waypoint_server.tracing import fail, start_step, trace_context_of

CHANNEL = "waypoint:servers"
# Apart from the others, so that they do not have to wait behind it on their way.
LATEST_CHANNEL = "waypoint:servers:latest"
MAX_WAITING_MESSAGES = 1_000
MAX_LATEST_PER_BATCH = 100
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
        self._waiting = asyncio.Queue[tuple[str, Span]](MAX_WAITING_MESSAGES)
        # Apart from the others, so that it can neither hold them up nor take their place.
        self._latest: dict[str, Mapping[str, object]] = {}
        self._has_latest = asyncio.Event()
        # Whether messages get through in each direction, once that is known.
        self._gets_through: dict[str, bool] = {}

    def send(self, message: Mapping[str, object]) -> None:
        span = start_step("send to other servers", SpanKind.PRODUCER)
        traced = {**message, "server": self._server_id, **trace_context_of(span)}
        try:
            self._waiting.put_nowait((json.dumps(traced), span))
        except asyncio.QueueFull as error:
            fail(span, error)
            span.end()
            self._note("to", "too many are waiting")

    def send_latest(self, key: str, message: Mapping[str, object]) -> None:
        """Send this, unless a newer message with the same key comes before it is its turn."""
        self._latest[key] = message
        self._has_latest.set()

    async def send_waiting(self) -> None:
        """Send what is waiting, until cancelled."""
        while True:
            messages = [await self._waiting.get()]
            while not self._waiting.empty():
                messages.append(self._waiting.get_nowait())
            error = await self._publish(CHANNEL, [message for message, _ in messages])
            for _, span in messages:
                if error:
                    fail(span, error)
                span.end()

    async def send_waiting_latest(self) -> None:
        """Send what send_latest was given, until cancelled."""
        while True:
            await self._has_latest.wait()
            batch = [
                self._latest.pop(key) for key in list(islice(self._latest, MAX_LATEST_PER_BATCH))
            ]
            if not self._latest:
                self._has_latest.clear()
            await self._publish(
                LATEST_CHANNEL,
                [json.dumps({**message, "server": self._server_id}) for message in batch],
            )

    async def _publish(self, channel: str, messages: Sequence[str]) -> Exception | None:
        """Returns what went wrong, if anything."""
        try:
            async with self._redis.pipeline(transaction=False) as pipeline:
                for message in messages:
                    pipeline.publish(channel, message)
                await pipeline.execute()
        except (RedisError, OSError) as error:
            self._note("to", repr(error))
            return error
        self._note("to")
        return None

    async def receive(self, channel: str, handle: Callable[[Mapping[str, Any]], None]) -> None:
        """Hand over every message from other servers on this channel, until cancelled."""
        while True:
            try:
                async with self._redis.pubsub() as subscription:
                    await subscription.subscribe(channel)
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
