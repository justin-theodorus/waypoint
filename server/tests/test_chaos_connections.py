"""Whether Postgres was away for the servers, which a chaos run must find out without luck."""

import asyncio
from collections.abc import Iterator
from urllib.parse import urlsplit
from uuid import uuid4

import psycopg
import pytest

from ..chaos import connections
from ..chaos.connections import have_all_ended, read_server_connections


@pytest.fixture
def own_database_url(postgres_url: str) -> Iterator[str]:
    """Where no server of another test is connected."""
    name = f"chaos_{uuid4().hex}"
    with psycopg.connect(postgres_url, autocommit=True) as postgres:
        postgres.execute(f"CREATE DATABASE {name}")
        yield urlsplit(postgres_url)._replace(path=f"/{name}").geturl()
        postgres.execute(f"DROP DATABASE {name} WITH (FORCE)")


@pytest.fixture(autouse=True)
def short_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(connections, "END_TIMEOUT_SECONDS", 0.5)


def test_postgres_was_away_when_every_connection_was_replaced(own_database_url: str) -> None:
    with psycopg.connect(own_database_url), psycopg.connect(own_database_url):
        before = asyncio.run(read_server_connections(own_database_url))
    assert len(before) == 2

    with psycopg.connect(own_database_url):
        assert asyncio.run(have_all_ended(own_database_url, before))


def test_postgres_was_not_away_while_one_connection_goes_on(own_database_url: str) -> None:
    with psycopg.connect(own_database_url):
        with psycopg.connect(own_database_url):
            before = asyncio.run(read_server_connections(own_database_url))

        assert not asyncio.run(have_all_ended(own_database_url, before))


def test_without_connections_nothing_shows_that_postgres_was_away(own_database_url: str) -> None:
    before = asyncio.run(read_server_connections(own_database_url))

    assert not asyncio.run(have_all_ended(own_database_url, before))
