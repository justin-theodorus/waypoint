import secrets
import unicodedata
from collections.abc import Iterable
from typing import Annotated

from psycopg import AsyncConnection
from psycopg.rows import class_row
from pydantic import AfterValidator, BaseModel, EmailStr, Field

ID_LENGTH = 32

MAX_DISPLAY_NAME_LENGTH = 40
LINE_BREAKS_AND_CONTROLS = frozenset({"Cc", "Zl", "Zp"})
# What Unicode calls Bidi_Control, which unicodedata does not have. Letters that are written from
# right to left do not need them.
TURN_TEXT = frozenset("\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")
# Letters and a symbol that fonts draw as nothing.
BLANKS = frozenset("\u115f\u1160\u2800\u3164\uffa0")


def _check_display_name(name: str) -> str:
    """The board has the same rules, in readDisplayName.ts."""
    if name != name.strip():
        raise ValueError("there are spaces around the name")
    if TURN_TEXT.intersection(name) or _categories(name) & LINE_BREAKS_AND_CONTROLS:
        raise ValueError("the name has characters that it cannot have")
    # A letter, number, symbol or punctuation mark.
    if not any(category[0] in "LNPS" for category in _categories(set(name) - BLANKS)):
        raise ValueError("there is nothing to see of the name")
    return name


def _categories(characters: Iterable[str]) -> set[str]:
    return {unicodedata.category(character) for character in characters}


type Email = Annotated[EmailStr, AfterValidator(str.lower)]
type DisplayName = Annotated[
    str, Field(max_length=MAX_DISPLAY_NAME_LENGTH), AfterValidator(_check_display_name)
]


class User(BaseModel):
    id: str
    email: str


class NamedUser(User):
    # What they chose for others to see, or None.
    display_name: str | None = None

    @property
    def name_for_others(self) -> str:
        return self.display_name or self.email.rpartition("@")[0]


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


async def find_named_user(connection: AsyncConnection, user: User) -> NamedUser:
    async with connection.cursor(row_factory=class_row(NamedUser)) as cursor:
        await cursor.execute("SELECT id, email, display_name FROM users WHERE id = %s", [user.id])
        named = await cursor.fetchone()
    assert named is not None
    return named


async def set_display_name(
    connection: AsyncConnection, user: User, display_name: str | None
) -> NamedUser:
    async with connection.cursor(row_factory=class_row(NamedUser)) as cursor:
        await cursor.execute(
            "UPDATE users SET display_name = %s WHERE id = %s RETURNING id, email, display_name",
            [display_name, user.id],
        )
        named = await cursor.fetchone()
    assert named is not None
    return named
