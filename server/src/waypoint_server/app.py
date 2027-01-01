import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Annotated

import psycopg
from fastapi import Depends, FastAPI, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from psycopg_pool import AsyncConnectionPool
from redis.asyncio import Redis
from redis.exceptions import RedisError

from waypoint_server.history_routes import history_routes
from waypoint_server.metrics import serve_metrics
from waypoint_server.rate_limit import UserLimits
from waypoint_server.rooms import Rooms
from waypoint_server.server_link import ServerLink
from waypoint_server.sessions import user_requirement
from waypoint_server.settings import load_settings
from waypoint_server.sharing import sharing_routes
from waypoint_server.sign_in import sign_in_routes
from waypoint_server.snapshots import SnapshotBuilder
from waypoint_server.sync import sync_routes
from waypoint_server.tracing import export_traces
from waypoint_server.trips import trip_routes
from waypoint_server.users import User

HEALTH_CHECK_TIMEOUT_SECONDS = 2
POSTGRES_CONNECTIONS = 10
# Without it, each attempt lasts minutes if Postgres has moved and nobody answers where it was.
POSTGRES_CONNECT_TIMEOUT_SECONDS = 5

# A cache in front of the server must not give one person's trips to another.
FORBID_CACHING = {"Cache-Control": "no-store"}

logger = logging.getLogger(__name__)


def create_app() -> FastAPI:
    # Uvicorn sets up only its own loggers.
    logging.basicConfig()
    logging.getLogger("waypoint_server").setLevel(logging.INFO)
    settings = load_settings()
    postgres = AsyncConnectionPool(
        settings.database_url,
        kwargs={"connect_timeout": POSTGRES_CONNECT_TIMEOUT_SECONDS},
        min_size=1,
        max_size=POSTGRES_CONNECTIONS,
        open=False,
    )
    redis = Redis.from_url(settings.redis_url)
    rooms = Rooms(
        postgres,
        ServerLink(settings.redis_url),
        settings.compare_interval_seconds,
        settings.presence_check_seconds,
    )
    snapshots = SnapshotBuilder(postgres)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        async with (
            export_traces(settings.traces_url, settings.trace_ratio),
            postgres,
            redis,
            rooms.running(),
            snapshots.running(),
            serve_metrics(settings.metrics_address, postgres),
        ):
            yield

    app = FastAPI(
        title="Waypoint",
        lifespan=lifespan,
        # Only our own board uses the API, so its description is not served.
        openapi_url=None,
        # FastAPI's own would record the address of every request, and some hold the ID of a trip.
        telemetry={"tracing": False, "metrics": False, "logs": False},
    )
    require_user = user_requirement(postgres)
    limits = UserLimits(redis)
    app.include_router(sign_in_routes(postgres, redis, settings, rooms))
    app.include_router(trip_routes(postgres, require_user, limits))
    app.include_router(sharing_routes(postgres, require_user, rooms))
    app.include_router(history_routes(postgres, require_user, limits))
    app.include_router(sync_routes(postgres, rooms, snapshots, settings.connections_per_second))

    @app.get("/api/me")
    async def me(user: Annotated[User, Depends(require_user)]) -> User:
        return user

    @app.middleware("http")
    async def forbid_caching(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        response.headers.update(FORBID_CACHING)
        return response

    @app.exception_handler(Exception)
    async def fail(_: Request, __: Exception) -> Response:
        # Starlette sends this answer around the middleware above. Uvicorn still logs the error.
        return PlainTextResponse(
            "Internal Server Error", status.HTTP_500_INTERNAL_SERVER_ERROR, FORBID_CACHING
        )

    @app.exception_handler(RequestValidationError)
    async def refuse(_: Request, error: RequestValidationError) -> JSONResponse:
        # Without the input, which may be private or not even valid Unicode.
        problems = [{"loc": problem["loc"], "msg": problem["msg"]} for problem in error.errors()]
        return JSONResponse({"detail": problems}, status.HTTP_422_UNPROCESSABLE_CONTENT)

    async def query_postgres() -> None:
        try:
            async with postgres.connection() as connection:
                await connection.execute("SELECT 1")
        except psycopg.OperationalError:
            # After a restart of Postgres, the other idle connections are broken too. Each would
            # fail whoever gets it next.
            await postgres.check()
            raise

    async def ping_redis() -> None:
        await redis.ping()

    @app.get("/healthz")
    async def healthz(response: Response) -> dict[str, bool]:
        postgres_ok, redis_ok = await asyncio.gather(
            _answers("Postgres", query_postgres), _answers("Redis", ping_redis)
        )
        # Without Redis, trips still work (ADR 0017). No other server would do better.
        if not postgres_ok:
            response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"postgres": postgres_ok, "redis": redis_ok}

    @app.get("/livez")
    async def livez(response: Response) -> None:
        # The background work has ended with an unexpected error, and closed this on its way out.
        # Uvicorn goes on without it, and only starting the server again helps.
        if postgres.closed:
            response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return app


async def _answers(name: str, check: Callable[[], Awaitable[None]]) -> bool:
    try:
        async with asyncio.timeout(HEALTH_CHECK_TIMEOUT_SECONDS):
            await check()
    except (TimeoutError, OSError, psycopg.Error, RedisError) as error:
        logger.warning("%s did not answer the health check: %r", name, error)
        return False
    return True
