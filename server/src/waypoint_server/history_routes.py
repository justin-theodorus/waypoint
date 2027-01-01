"""The history of a trip for its members to read (ADR 0030)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field, StringConstraints
from waypoint_core import OperationId

from waypoint_server.history import (
    MAX_NEW_OPERATIONS,
    count_lacking,
    find_missing_operations,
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
    # In no particular order. Empty if there are too many, and then the newest page has to do.
    operations: list[dict[str, object]]
    is_complete: bool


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
        trip_id: Id, body: KnownHistory, user: Annotated[User, Depends(require_user)]
    ) -> MissingHistory:
        """What came after this version vector, wherever in the history that is."""
        async with _reading(trip_id, user) as connection:
            stored = await read_version_vector(connection, trip_id)
            if count_lacking(stored, body.version_vector) > MAX_NEW_OPERATIONS:
                return MissingHistory(operations=[], is_complete=False)
            operations = await find_missing_operations(connection, trip_id, body.version_vector)
        return MissingHistory(operations=operations, is_complete=True)

    @asynccontextmanager
    async def _reading(trip_id: str, user: User) -> AsyncIterator[AsyncConnection]:
        await limits.spend(HISTORY_READS, user)
        async with postgres.connection() as connection:
            if await lock_role(connection, trip_id, user) is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, NO_ACCESS)
            yield connection

    return router


def _read_id(name: str) -> OperationId:
    replica_id, _, seq = name.partition(":")
    return OperationId(replica_id, int(seq))
