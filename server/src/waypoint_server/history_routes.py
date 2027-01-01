"""The history of a trip for its members to read (ADR 0030)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field, StringConstraints, ValidationError
from waypoint_core import OperationId

from waypoint_server.history import (
    count_lacking,
    read_missing,
    read_newest_page,
    read_page_back_to,
    read_page_before,
    read_version_vector,
)
from waypoint_server.members import lock_role
from waypoint_server.rate_limit import RateLimit, UserLimits
from waypoint_server.rooms import NO_ACCESS
from waypoint_server.sessions import RequireUser
from waypoint_server.sharing import Id
from waypoint_server.users import User

# An open history reads at most once a second, so this is enough for several at the same time.
HISTORY_READS = RateLimit("history", 240, 60, "You have loaded history very often.")
# What JavaScript can count to.
MAX_SEQ = 999_999_999_999_999
# A version vector of several thousand replicas.
MAX_KNOWN_BYTES = 256 * 1024

# A replica ID and a sequence number.
type OperationName = Annotated[str, Query(pattern=r"^[0-9a-f]{32}:[1-9][0-9]{0,14}$")]
type ReplicaId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
type Seq = Annotated[int, Field(ge=1, le=MAX_SEQ)]


class History(BaseModel):
    # Newest first, and as replicas send them.
    operations: list[dict[str, object]]
    has_older: bool
    # What was stored when the newest page was read, to ask for what is missing later.
    version_vector: dict[str, int] | None = None


class KnownHistory(BaseModel):
    version_vector: dict[ReplicaId, Seq]


class MissingHistory(BaseModel):
    # In no particular order.
    operations: list[dict[str, object]]
    # How many more there are, to be asked for next.
    left_count: int


def history_routes(
    postgres: AsyncConnectionPool, require_user: RequireUser, limits: UserLimits
) -> APIRouter:
    router = APIRouter(prefix="/api/trips/{trip_id}/history")

    @router.get("", response_model_exclude_unset=True)
    async def read_history(
        trip_id: Id,
        user: Annotated[User, Depends(require_user)],
        before: OperationName | None = None,
        back_to: OperationName | None = None,
    ) -> History:
        """The newest page, or the page before an operation.

        With back_to, which only boards of an earlier version send, also what is newer than an
        operation.
        """
        await limits.spend(HISTORY_READS, user)
        async with _reading(trip_id, user) as connection:
            if back_to:
                page = await read_page_back_to(connection, trip_id, _read_id(back_to))
            elif before:
                page = await read_page_before(connection, trip_id, _read_id(before))
            else:
                # First, so that what comes in between is asked for again and not left out.
                vector = await read_version_vector(connection, trip_id)
                page = await read_newest_page(connection, trip_id)
                return History(
                    operations=page.operations, has_older=page.has_older, version_vector=vector
                )
        return History(operations=page.operations, has_older=page.has_older)

    @router.post("/missing")
    async def read_missing_history(
        trip_id: Id, request: Request, user: Annotated[User, Depends(require_user)]
    ) -> MissingHistory:
        """What came after a version vector, wherever in the history that is, or some of it."""
        await limits.spend(HISTORY_READS, user)
        known = await _read_known(request)
        async with _reading(trip_id, user) as connection:
            stored = await read_version_vector(connection, trip_id)
            operations = await read_missing(connection, trip_id, stored, known)
        left_count = count_lacking(stored, known) - len(operations)
        return MissingHistory(operations=operations, left_count=left_count)

    @asynccontextmanager
    async def _reading(trip_id: str, user: User) -> AsyncIterator[AsyncConnection]:
        async with postgres.connection() as connection:
            if await lock_role(connection, trip_id, user) is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, NO_ACCESS)
            yield connection

    return router


def _read_id(name: str) -> OperationId:
    replica_id, _, seq = name.partition(":")
    return OperationId(replica_id, int(seq))


async def _read_known(request: Request) -> dict[str, int]:
    """The version vector in the request. Read only now, because parsing a long one takes time."""
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_KNOWN_BYTES:
            raise HTTPException(
                status.HTTP_413_CONTENT_TOO_LARGE, "The version vector is too long."
            )
    try:
        return KnownHistory.model_validate_json(bytes(body)).version_vector
    except ValidationError as error:
        # Without what is wrong, which can be longer than the request.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The version vector is not valid."
        ) from error
