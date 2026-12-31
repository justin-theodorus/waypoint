from typing import Any
from uuid import uuid4

import pytest

from .conftest import CreateUsers, Server, sign_in
from .sync_client import create_trip, join_trip, now_ms

TRIP: dict[str, Any] = {
    "name": "Lisbon with friends",
    "destination": "Lisbon",
    "start_date": "2027-05-01",
    "day_count": 4,
}


def test_creating_a_trip_makes_its_creator_the_owner(server: Server) -> None:
    client = sign_in(server, "owner@example.com")

    response = client.post("/api/trips", json=TRIP)

    assert response.status_code == 201
    trip = response.json()
    assert trip == {**TRIP, "id": trip["id"], "role": "owner"}
    assert client.get("/api/trips").json() == [trip]


def test_people_see_only_trips_they_are_a_member_of(server: Server) -> None:
    ines = sign_in(server, "ines@example.com")
    joao = sign_in(server, "joao@example.com")
    ines.post("/api/trips", json={**TRIP, "name": "Ines's trip"})
    joao.post("/api/trips", json={**TRIP, "name": "Joao's trip"})

    assert [trip["name"] for trip in ines.get("/api/trips").json()] == ["Ines's trip"]
    assert [trip["name"] for trip in joao.get("/api/trips").json()] == ["Joao's trip"]


def test_trips_are_listed_by_start_date(server: Server) -> None:
    client = sign_in(server, "order@example.com")
    for start_date in ["2027-06-01", "2027-04-01", "2027-05-01"]:
        client.post("/api/trips", json={**TRIP, "start_date": start_date})

    dates = [trip["start_date"] for trip in client.get("/api/trips").json()]

    assert dates == ["2027-04-01", "2027-05-01", "2027-06-01"]


def test_the_list_follows_changes_to_a_trip(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)
    with join_trip(server, ada, trip_id) as connection:
        replica = connection.replica
        connection.send_operations(
            replica.set_trip_field("name", "Porto instead", now_ms=now_ms()),
            replica.set_trip_field("destination", "Porto", now_ms=now_ms()),
            replica.set_trip_field("start_date", "2027-06-01", now_ms=now_ms()),
            connection.add_day(),
        )
        connection.receive()

    client = server.client()
    client.cookies.set("waypoint_session", ada.session)

    assert client.get("/api/trips").json() == [
        {
            "id": trip_id,
            "name": "Porto instead",
            "destination": "Porto",
            "start_date": "2027-06-01",
            "day_count": 4,
            "role": "owner",
        }
    ]


def test_spaces_around_names_are_dropped(server: Server) -> None:
    client = sign_in(server, "spaces@example.com")

    trip = client.post("/api/trips", json={**TRIP, "name": "  Lisbon ", "destination": " PT "})

    assert (trip.json()["name"], trip.json()["destination"]) == ("Lisbon", "PT")


@pytest.mark.parametrize(
    "change",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 101},
        {"name": "a\x00b"},
        {"destination": ""},
        {"destination": "x" * 101},
        {"start_date": "2027-02-30"},
        {"start_date": "9999-12-31"},
        {"start_date": None},
        {"day_count": 0},
        {"day_count": 61},
        {"day_count": 1.5},
    ],
)
def test_invalid_trips_are_refused(server: Server, change: dict[str, Any]) -> None:
    client = sign_in(server, f"{uuid4().hex}@example.com")

    assert client.post("/api/trips", json={**TRIP, **change}).status_code == 422
    assert client.get("/api/trips").json() == []


def test_a_trip_can_have_sixty_days(server: Server) -> None:
    client = sign_in(server, "sixty@example.com")

    assert client.post("/api/trips", json={**TRIP, "day_count": 60}).status_code == 201


def test_trips_need_a_signed_in_person(server: Server) -> None:
    client = server.client()

    assert client.get("/api/trips").status_code == 401
    assert client.post("/api/trips", json=TRIP).status_code == 401
