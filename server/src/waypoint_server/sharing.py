"""Who is on a trip, and how its owner decides that: invites, roles, removals and deletion."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, status
from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field, StringConstraints

from waypoint_server.invites import (
    Invite,
    accept_invite,
    create_invite,
    find_invites,
    revoke_all_invites,
    revoke_invite,
)
from waypoint_server.members import (
    InvitedRole,
    Member,
    MemberName,
    Role,
    change_role,
    find_member_names,
    find_members,
    lock_out,
    lock_role,
    remove_everyone,
    remove_member,
)
from waypoint_server.rooms import NO_ACCESS, Rooms
from waypoint_server.sessions import RequireUser
from waypoint_server.users import User

MAX_INVITE_LIFETIME_SECONDS = 30 * 24 * 60 * 60
MAX_TOKEN_LENGTH = 100

type Id = Annotated[str, Path(pattern=r"^[0-9a-f]{32}$")]


class NewInvite(BaseModel):
    role: InvitedRole
    lifetime_seconds: Annotated[int, Field(ge=1, le=MAX_INVITE_LIFETIME_SECONDS)]


class CreatedInvite(Invite):
    token: str


class InviteToken(BaseModel):
    token: Annotated[str, StringConstraints(max_length=MAX_TOKEN_LENGTH)]


class AcceptedInvite(BaseModel):
    trip_id: str


class NewRole(BaseModel):
    role: InvitedRole


def sharing_routes(
    postgres: AsyncConnectionPool, require_user: RequireUser, rooms: Rooms
) -> APIRouter:
    router = APIRouter(prefix="/api")
    signed_in = Depends(require_user)

    @router.delete("/trips/{trip_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def delete_trip(trip_id: Id, user: Annotated[User, signed_in]) -> None:
        """Without members the trip is gone for everyone. Its operations stay (ADR 0021)."""
        former_ids: list[str] = []
        try:
            async with postgres.connection() as connection:
                # Before the role is read, so that a second deletion finds none.
                await lock_out(connection, trip_id, user)
                await _require_owner(connection, trip_id, user)
                # Before the members, so that nobody comes in between.
                await revoke_all_invites(connection, trip_id)
                former_ids = await remove_everyone(connection, trip_id)
        finally:
            # Also after a failure, because the change may be stored all the same.
            for member_id in former_ids:
                await rooms.recheck_access(trip_id, member_id)

    @router.get("/trips/{trip_id}/members", response_model_exclude_none=True)
    async def list_members(trip_id: Id, user: Annotated[User, signed_in]) -> list[Member]:
        async with postgres.connection() as connection:
            await _require_owner(connection, trip_id, user)
            return await find_members(connection, trip_id)

    @router.get("/trips/{trip_id}/member-names")
    async def list_member_names(trip_id: Id, user: Annotated[User, signed_in]) -> list[MemberName]:
        async with postgres.connection() as connection:
            await _require_role(connection, trip_id, user)
            return await find_member_names(connection, trip_id)

    @router.patch("/trips/{trip_id}/members/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def give_role(
        trip_id: Id, member_id: Id, body: NewRole, user: Annotated[User, signed_in]
    ) -> None:
        async with _changing_member(trip_id, member_id, user) as connection:
            if not await change_role(connection, trip_id, member_id, body.role):
                raise _not_a_member()

    @router.delete("/trips/{trip_id}/members/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def remove(trip_id: Id, member_id: Id, user: Annotated[User, signed_in]) -> None:
        async with _changing_member(trip_id, member_id, user) as connection:
            # Before the member, so that they cannot come back in between with a link they know.
            await revoke_all_invites(connection, trip_id)
            if not await remove_member(connection, trip_id, member_id):
                raise _not_a_member()

    @asynccontextmanager
    async def _changing_member(
        trip_id: str, member_id: str, owner: User
    ) -> AsyncIterator[AsyncConnection]:
        """Every change of a member's access goes through here, to reach open connections too."""
        try:
            async with postgres.connection() as connection:
                await _require_owner(connection, trip_id, owner)
                _require_someone_else(member_id, owner)
                yield connection
        finally:
            # Also after a failure, because the change may be stored all the same.
            await rooms.recheck_access(trip_id, member_id)

    @router.get("/trips/{trip_id}/invites")
    async def list_invites(trip_id: Id, user: Annotated[User, signed_in]) -> list[Invite]:
        async with postgres.connection() as connection:
            await _require_owner(connection, trip_id, user)
            return await find_invites(connection, trip_id)

    @router.post("/trips/{trip_id}/invites", status_code=status.HTTP_201_CREATED)
    async def invite(
        trip_id: Id, body: NewInvite, user: Annotated[User, signed_in]
    ) -> CreatedInvite:
        async with postgres.connection() as connection:
            await _require_owner(connection, trip_id, user)
            created, token = await create_invite(
                connection, trip_id, body.role, body.lifetime_seconds
            )
        return CreatedInvite(**created.model_dump(), token=token)

    @router.delete("/trips/{trip_id}/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def revoke(trip_id: Id, invite_id: Id, user: Annotated[User, signed_in]) -> None:
        async with postgres.connection() as connection:
            await _require_owner(connection, trip_id, user)
            await revoke_invite(connection, trip_id, invite_id)

    # The token is in the body, because addresses end up in logs.
    @router.post("/invites/accept")
    async def accept(body: InviteToken, user: Annotated[User, signed_in]) -> AcceptedInvite:
        async with postgres.connection() as connection:
            trip_id = await accept_invite(connection, body.token, user)
        if trip_id is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                "This invite link does not work, or no longer does. Ask for a new one.",
            )
        return AcceptedInvite(trip_id=trip_id)

    return router


async def _require_role(connection: AsyncConnection, trip_id: str, user: User) -> Role:
    role = await lock_role(connection, trip_id, user)
    if role is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NO_ACCESS)
    return role


async def _require_owner(connection: AsyncConnection, trip_id: str, user: User) -> None:
    if await _require_role(connection, trip_id, user) != "owner":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner of the trip can do this.")


def _require_someone_else(member_id: str, owner: User) -> None:
    if member_id == owner.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "The owner of a trip cannot change.")


def _not_a_member() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "That person is not a member of this trip.")
