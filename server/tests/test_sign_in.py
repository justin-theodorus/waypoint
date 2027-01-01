import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

import httpx
import pytest

from .conftest import CreateUsers, Server, StartServer, sign_in

WRONG_CODE_LIMIT = 5
CODES_PER_EMAIL_LIMIT = 20
CODES_PER_EMAIL_AND_ADDRESS_LIMIT = 5
CODES_PER_ADDRESS_LIMIT = 20
GUESSES_PER_ADDRESS_LIMIT = 50


def ask_for_code(client: httpx.Client, email: str) -> str:
    response = client.post("/api/sign-in/codes", json={"email": email})
    assert response.status_code == 201, response.text
    return str(response.json()["challenge"])


def enter_code(client: httpx.Client, challenge: str, code: str) -> httpx.Response:
    return client.post("/api/sign-in", json={"challenge": challenge, "code": code})


def wrong(code: str) -> str:
    return f"{(int(code) + 1) % 10 ** len(code):0{len(code)}d}"


def test_the_code_from_the_log_signs_a_person_in(server: Server) -> None:
    client = server.client()
    challenge = ask_for_code(client, "ada@example.com")

    response = enter_code(client, challenge, server.logged_code("ada@example.com"))

    assert response.status_code == 200
    assert response.json()["email"] == "ada@example.com"
    assert client.get("/api/me").json() == response.json()


def test_the_same_person_returns_whatever_the_case_of_their_email(server: Server) -> None:
    first = sign_in(server, "grace@example.com").get("/api/me").json()
    client = server.client()
    challenge = ask_for_code(client, " Grace@Example.com ")

    response = enter_code(client, challenge, server.logged_code("grace@example.com"))

    assert response.json() == first


def test_user_ids_can_be_written_in_operations(server: Server) -> None:
    user_id = sign_in(server, "hex@example.com").get("/api/me").json()["id"]

    assert set(user_id) <= set("0123456789abcdef")


def test_a_code_works_once(server: Server) -> None:
    client = server.client()
    challenge = ask_for_code(client, "once@example.com")
    code = server.logged_code("once@example.com")
    assert enter_code(client, challenge, code).status_code == 200

    again = server.client()

    assert enter_code(again, challenge, code).status_code == 400
    assert again.get("/api/me").status_code == 401


def test_a_code_sent_many_times_at_once_works_once(server: Server) -> None:
    client = server.client()
    challenge = ask_for_code(client, "race@example.com")
    code = server.logged_code("race@example.com")

    def enter_in_same_browser(_: int) -> int:
        with server.client() as own:
            own.cookies = client.cookies
            return enter_code(own, challenge, code).status_code

    with ThreadPoolExecutor(max_workers=5) as pool:
        statuses = sorted(pool.map(enter_in_same_browser, range(5)))

    assert statuses == [200, 400, 400, 400, 400]


def test_a_code_works_only_for_the_browser_that_asked_for_it(server: Server) -> None:
    ask_for_code(server.client(), "target@example.com")
    code = server.logged_code("target@example.com")
    attacker = server.client()
    challenge = ask_for_code(attacker, "attacker@example.com")

    assert enter_code(attacker, challenge, code).status_code == 400


def test_a_code_expires(start_server: StartServer) -> None:
    server = start_server(WAYPOINT_CODE_LIFETIME_SECONDS="1")
    client = server.client()
    challenge = ask_for_code(client, "late@example.com")
    code = server.logged_code("late@example.com")
    time.sleep(1.1)

    assert enter_code(client, challenge, code).status_code == 400


def test_a_session_expires(start_server: StartServer) -> None:
    server = start_server(WAYPOINT_SESSION_LIFETIME_SECONDS="1")
    client = sign_in(server, "session@example.com")
    cookie = client.cookies["waypoint_session"]
    time.sleep(1.1)

    # Sent by hand, because the client itself drops an expired cookie.
    response = server.client().get("/api/me", headers={"Cookie": f"waypoint_session={cookie}"})

    assert response.status_code == 401


def test_too_many_wrong_guesses_use_up_the_code(server: Server) -> None:
    client = server.client()
    challenge = ask_for_code(client, "guess@example.com")
    code = server.logged_code("guess@example.com")
    for _ in range(WRONG_CODE_LIMIT):
        assert enter_code(client, challenge, wrong(code)).status_code == 400

    assert enter_code(client, challenge, code).status_code == 400


def test_a_typo_leaves_the_code_usable(server: Server) -> None:
    client = server.client()
    challenge = ask_for_code(client, "typo@example.com")
    code = server.logged_code("typo@example.com")
    assert enter_code(client, challenge, wrong(code)).status_code == 400

    assert enter_code(client, challenge, code).status_code == 200


def test_codes_for_one_email_are_limited_from_any_address(server: Server) -> None:
    for _ in range(CODES_PER_EMAIL_LIMIT):
        ask_for_code(server.client(), "flood@example.com")

    response = server.client().post("/api/sign-in/codes", json={"email": "FLOOD@example.com"})

    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0


def test_someone_who_floods_an_email_does_not_lock_its_owner_out(server: Server) -> None:
    attacker = server.client()
    for _ in range(CODES_PER_EMAIL_AND_ADDRESS_LIMIT):
        ask_for_code(attacker, "victim@example.com")

    refused = attacker.post("/api/sign-in/codes", json={"email": "victim@example.com"})

    assert refused.status_code == 429
    ask_for_code(server.client(), "victim@example.com")


def test_codes_from_one_address_are_limited_for_any_email(server: Server) -> None:
    client = server.client()
    for number in range(CODES_PER_ADDRESS_LIMIT):
        ask_for_code(client, f"many-{number}@example.com")

    response = client.post("/api/sign-in/codes", json={"email": "many-more@example.com"})

    assert response.status_code == 429


def test_guesses_from_one_address_are_limited(server: Server) -> None:
    client = server.client()
    for _ in range(GUESSES_PER_ADDRESS_LIMIT):
        assert enter_code(client, "unknown", "00000000").status_code == 400

    assert enter_code(client, "unknown", "00000000").status_code == 429


def test_ipv6_addresses_of_one_network_share_a_limit(server: Server) -> None:
    def ask(number: int) -> int:
        return httpx.post(
            f"{server.url}/api/sign-in/codes",
            headers={"X-Forwarded-For": f"2001:db8::{number:x}"},
            json={"email": f"v6-{number}@example.com"},
        ).status_code

    statuses = [ask(number) for number in range(1, CODES_PER_ADDRESS_LIMIT + 2)]

    assert statuses == [201] * CODES_PER_ADDRESS_LIMIT + [429]


def test_ipv4_addresses_written_as_ipv6_do_not_share_a_limit(server: Server) -> None:
    statuses = {
        httpx.post(
            f"{server.url}/api/sign-in/codes",
            headers={"X-Forwarded-For": f"::ffff:10.9.0.{number}"},
            json={"email": f"mapped-{number}@example.com"},
        ).status_code
        for number in range(1, CODES_PER_ADDRESS_LIMIT + 2)
    }

    assert statuses == {201}


@pytest.mark.parametrize("email", ["", "ada", "ada@", "ada@example.com\nBcc: eve@example.com"])
def test_an_invalid_email_is_refused(server: Server, email: str) -> None:
    assert server.client().post("/api/sign-in/codes", json={"email": email}).status_code == 422


def test_text_that_is_not_valid_unicode_is_refused(server: Server) -> None:
    response = server.client().post(
        "/api/sign-in/codes",
        content=b'{"email": "\\ud800@example.com"}',
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 422


@pytest.mark.parametrize("cookie", ["", "waypoint_session=", "waypoint_session=made-up"])
def test_nobody_is_signed_in_without_a_real_session(server: Server, cookie: str) -> None:
    response = server.client().get("/api/me", headers={"Cookie": cookie})

    assert response.status_code == 401


def test_answers_are_never_cached(server: Server) -> None:
    client = sign_in(server, "cache@example.com")

    assert client.get("/api/trips").headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    ("method", "path", "status"),
    [
        ("GET", "/api/me", 401),
        ("GET", "/api/made-up", 404),
        ("DELETE", "/api/me", 405),
        ("POST", "/api/sign-in/codes", 422),
    ],
)
def test_errors_are_never_cached(server: Server, method: str, path: str, status: int) -> None:
    response = server.client().request(method, path)

    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"


def test_unexpected_errors_are_never_cached(
    start_server: StartServer, create_users: CreateUsers, postgres_url: str
) -> None:
    [ada] = create_users(1)
    without_tables = urlsplit(postgres_url)._replace(path="/postgres").geturl()
    server = start_server(WAYPOINT_DATABASE_URL=without_tables)

    response = server.client(ada).get("/api/me")

    assert response.status_code == 500
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_the_api_description_is_not_public(server: Server, path: str) -> None:
    assert httpx.get(f"{server.url}{path}").status_code == 404
