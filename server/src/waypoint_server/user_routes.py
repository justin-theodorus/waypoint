"""Who is signed in, and the name that others see them by (ADR 0037)."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel

from waypoint_server.rate_limit import RateLimit, UserLimits
from waypoint_server.sessions import RequireUser
from waypoint_server.sharing import Id
from waypoint_server.users import DisplayName, NamedUser, User, find_named_user, set_display_name

NAME_CHANGES = RateLimit("names", 30, 60 * 60, "You have changed your name often.")


class NewDisplayName(BaseModel):
    # Null removes it.
    display_name: DisplayName | None


def user_routes(
    postgres: AsyncConnectionPool, require_user: RequireUser, limits: UserLimits
) -> APIRouter:
    router = APIRouter(prefix="/api")

    @router.get("/me", response_model_exclude_none=True)
    async def me(user: Annotated[User, Depends(require_user)]) -> NamedUser:
        async with postgres.connection() as connection:
            return await find_named_user(connection, user)

    @router.put("/users/{user_id}/display-name", response_model_exclude_none=True)
    async def choose_display_name(
        user_id: Id, body: NewDisplayName, user: Annotated[User, Depends(require_user)]
    ) -> NamedUser:
        # A tab may have missed that someone else signed in. Its board then asks who it is.
        if user_id != user.id:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Someone else has signed in.")
        await limits.spend(NAME_CHANGES, user)
        async with postgres.connection() as connection:
            return await set_display_name(connection, user, body.display_name)

    return router
