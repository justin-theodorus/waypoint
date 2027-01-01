import time

from waypoint_core import Replica

from .conftest import CreateUsers, Server, StartServer, sign_in
from .sync_client import (
    Connection,
    ack_of,
    create_trip,
    join_trip,
    open_socket,
)

SIGN_IN = "/api/sign-in"


def test_signing_out_ends_the_session_and_removes_the_cookie(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    browser = server.client(ada)

    response = browser.delete(SIGN_IN)

    assert response.status_code == 204
    cookie = response.headers["Set-Cookie"]
    assert cookie.startswith('waypoint_session="";')
    assert "Max-Age=0" in cookie
    # A new client, because someone may have kept the cookie.
    assert server.client(ada).get("/api/me").status_code == 401
    with open_socket(server, ada.session) as socket:
        answer = Connection(socket, Replica("0" * 32, ada.id)).receive()
    assert answer["code"] == "signed_out"


def test_a_browser_drops_the_cookie_that_it_got_when_signing_in(server: Server) -> None:
    browser = sign_in(server, "leaving@example.com")
    assert browser.cookies

    browser.delete(SIGN_IN)

    assert not browser.cookies


def test_signing_out_can_be_repeated(server: Server, create_users: CreateUsers) -> None:
    """The answer to the first time may have been lost."""
    [ada] = create_users(1)

    for _ in range(2):
        assert server.client(ada).delete(SIGN_IN).status_code == 204
    assert server.client().delete(SIGN_IN).status_code == 204


def test_signing_out_leaves_the_sessions_of_other_browsers_alone(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    phone = sign_in(server, ada.email)
    trip_id = create_trip(server, ada)
    session = phone.cookies["waypoint_session"]

    with open_socket(server, session) as socket:
        on_phone = Connection(socket, Replica("1" * 32, ada.id))
        on_phone.join(trip_id)
        assert server.client(ada).delete(SIGN_IN).status_code == 204

        day = on_phone.add_day()
        on_phone.send_operations(day)
        assert on_phone.receive() == ack_of(day)
    assert phone.get("/api/me").status_code == 200


def test_signing_out_ends_every_open_connection_of_the_session(
    server: Server, create_users: CreateUsers
) -> None:
    [ada] = create_users(1)
    lisbon, porto = create_trip(server, ada), create_trip(server, ada)

    with join_trip(server, ada, lisbon) as first, join_trip(server, ada, porto) as second:
        server.client(ada).delete(SIGN_IN)

        for connection in (first, second):
            assert connection.receive()["code"] == "signed_out"
            assert connection.is_closed_by_server()


def test_nobody_joins_a_trip_after_signing_out(server: Server, create_users: CreateUsers) -> None:
    [ada] = create_users(1)
    trip_id = create_trip(server, ada)

    with open_socket(server, ada.session) as socket:
        # Until the server has looked at the cookie and waits for the hello.
        time.sleep(0.5)
        server.client(ada).delete(SIGN_IN)

        connection = Connection(socket, Replica("2" * 32, ada.id))
        assert connection.join(trip_id)["code"] == "signed_out"
        assert connection.is_closed_by_server()


def test_another_site_cannot_sign_someone_out(server: Server, create_users: CreateUsers) -> None:
    """A page elsewhere can send a form or a link, but must ask before it sends a DELETE."""
    [ada] = create_users(1)
    browser = server.client(ada)
    origin = {"Origin": "https://elsewhere.example"}

    browser.get(SIGN_IN, headers=origin)
    browser.post(SIGN_IN, headers=origin, data={"_method": "DELETE"})
    asked = browser.options(SIGN_IN, headers={**origin, "Access-Control-Request-Method": "DELETE"})

    assert not asked.is_success
    assert "Access-Control-Allow-Origin" not in asked.headers
    assert browser.get("/api/me").status_code == 200


def test_the_cookie_is_removed_with_the_attributes_it_was_set_with(
    start_server: StartServer, create_users: CreateUsers
) -> None:
    """A browser ignores an answer about a secure cookie that is not secure itself."""
    server = start_server(
        WAYPOINT_LOCAL="",
        WAYPOINT_SMTP_URL="smtps://user:password@127.0.0.1:465",
        WAYPOINT_EMAIL_FROM="waypoint@example.com",
    )
    [ada] = create_users(1)

    cookie = server.client(ada).delete(SIGN_IN).headers["Set-Cookie"]

    for attribute in ("HttpOnly", "Path=/", "SameSite=lax", "Secure"):
        assert attribute in cookie
