import secrets
from typing import Annotated

from psycopg import AsyncConnection
from psycopg.rows import class_row
from pydantic import AfterValidator, BaseModel, EmailStr

ID_LENGTH = 32

type Email = Annotated[EmailStr, AfterValidator(str.lower)]


class User(BaseModel):
    id: str
    email: str


def new_id() -> str:
    return secrets.token_hex(ID_LENGTH // 2)


async def find_or_create_user(connection: AsyncConnection, email: str) -> User:
    async with connection.cursor(row_factory=class_row(User)) as cursor:
        # The update changes nothing, but makes an existing row come back.
        await cursor.execute(
            """
            INSERT INTO users (id, email) VALUES (%s, %s)
            ON CONFLICT (email) DO UPDATE SET email = excluded.email
            RETURNING id, email
            """,
            [new_id(), email],
        )
        user = await cursor.fetchone()
    assert user is not None
    return user
