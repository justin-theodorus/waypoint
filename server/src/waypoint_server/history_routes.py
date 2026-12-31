"""The history of a trip for its members to read (ADR 0030)."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel
from waypoint_core import OperationId, operation_from_json

from waypoint_server.history import (
    has_older_operations,
    read_newest_operations,
    read_operations_back_to,
)
from waypoint_server.members import lock_role
from waypoint_server.rooms import NO_ACCESS
from waypoint_server.sessions import RequireUser
from waypoint_server.sharing import Id
from waypoint_server.users import User

# A replica ID and a sequence number that JavaScript can count to.
type OperationName = Annotated[str, Query(pattern=r"^[0-9a-f]{32}:[1-9][0-9]{0,14}$")]


class History(BaseModel):
    # Newest first, and as replicas send them.
    operations: list[dict[str, object]]
    has_older: bool


def history_routes(postgres: AsyncConnectionPool, require_user: RequireUser) -> APIRouter:
    router = APIRouter()

    @router.get("/api/trips/{trip_id}/history")
    async def read_history(
        trip_id: Id,
        user: Annotated[User, Depends(require_user)],
        before: OperationName | None = None,
        back_to: OperationName | None = None,
    ) -> History:
        """The page before an operation, or everything back to one, or the newest page."""
        async with postgres.connection() as connection:
            if await lock_role(connection, trip_id, user) is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, NO_ACCESS)
            if back_to:
                operations = await read_operations_back_to(connection, trip_id, _read_id(back_to))
            else:
                operations = await read_newest_operations(
                    connection, trip_id, _read_id(before) if before else None
                )
            if not operations:
                return History(operations=[], has_older=False)
            oldest = operation_from_json(operations[-1]).id
            has_older = await has_older_operations(connection, trip_id, oldest)
        return History(operations=operations, has_older=has_older)

    return router


def _read_id(name: str) -> OperationId:
    replica_id, _, seq = name.partition(":")
    return OperationId(replica_id, int(seq))
