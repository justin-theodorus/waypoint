import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import psycopg
from fastapi import FastAPI, Response, status
from psycopg_pool import AsyncConnectionPool
from redis.asyncio import Redis
from redis.exceptions import RedisError

from waypoint_server.settings import load_settings

HEALTH_CHECK_TIMEOUT_SECONDS = 2

logger = logging.getLogger(__name__)


def create_app() -> FastAPI:
    settings = load_settings()
    postgres = AsyncConnectionPool(settings.database_url, min_size=1, open=False)
    redis = Redis.from_url(settings.redis_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        async with postgres, redis:
            yield

    app = FastAPI(title="Waypoint", lifespan=lifespan)

    async def query_postgres() -> None:
        async with postgres.connection() as connection:
            await connection.execute("SELECT 1")

    async def ping_redis() -> None:
        await redis.ping()

    @app.get("/healthz")
    async def healthz(response: Response) -> dict[str, bool]:
        postgres_ok, redis_ok = await asyncio.gather(
            _answers("Postgres", query_postgres), _answers("Redis", ping_redis)
        )
        if not (postgres_ok and redis_ok):
            response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"postgres": postgres_ok, "redis": redis_ok}

    return app


async def _answers(name: str, check: Callable[[], Awaitable[None]]) -> bool:
    try:
        async with asyncio.timeout(HEALTH_CHECK_TIMEOUT_SECONDS):
            await check()
    except (TimeoutError, OSError, psycopg.Error, RedisError) as error:
        logger.warning("%s did not answer the health check: %r", name, error)
        return False
    return True
