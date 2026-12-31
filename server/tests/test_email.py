import re
import secrets
import socket
import ssl
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass, field
from email import message_from_bytes, policy
from pathlib import Path
from urllib.parse import quote

import pytest
import trustme
from aiosmtpd.controller import Controller
from aiosmtpd.smtp import SMTP, AuthResult, Envelope, LoginPassword, Session

from .conftest import StartServer

USERNAME = b"user"
# With characters that a URL has to encode.
PASSWORD = f"{secrets.token_hex(8)}/+"


@dataclass
class Mailbox:
    messages: list[bytes] = field(default_factory=list)

    async def handle_DATA(  # noqa: N802
        self, server: SMTP, session: Session, envelope: Envelope
    ) -> str:
        assert envelope.original_content is not None
        self.messages.append(envelope.original_content)
        return "250 OK"


@dataclass(frozen=True)
class MailServer:
    port: int
    ca: Path
    mailbox: Mailbox


@pytest.fixture
def mail_server(tmp_path: Path) -> Iterator[MailServer]:
    """A mail server that requires TLS and a password, as a real provider does."""
    ca = trustme.CA()
    ca_path = tmp_path / "ca.pem"
    ca.cert_pem.write_to_path(ca_path)
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ca.issue_cert("127.0.0.1").configure_cert(context)

    def authenticate(
        server: SMTP, session: Session, envelope: Envelope, mechanism: str, login: LoginPassword
    ) -> AuthResult:
        accepted = login.login == USERNAME and login.password == PASSWORD.encode()
        return AuthResult(success=accepted, handled=accepted)

    # The controller cannot pick a free port itself.
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port: int = free.getsockname()[1]
    mailbox = Mailbox()
    controller = Controller(
        mailbox,
        hostname="127.0.0.1",
        port=port,
        ssl_context=context,
        authenticator=authenticate,
        auth_required=True,
        # This flag means STARTTLS. The whole connection is already encrypted.
        auth_require_tls=False,
    )
    controller.start()
    yield MailServer(port, ca_path, mailbox)
    controller.stop()


@pytest.mark.filterwarnings("ignore:Requiring AUTH while not requiring TLS")
def test_configured_server_emails_the_code_and_keeps_it_out_of_the_log(
    start_server: StartServer, mail_server: MailServer
) -> None:
    server = start_server(
        WAYPOINT_LOCAL="",
        WAYPOINT_SMTP_URL=f"smtps://user:{quote(PASSWORD, safe='')}@127.0.0.1:{mail_server.port}",
        WAYPOINT_EMAIL_FROM="Waypoint <waypoint@example.com>",
        SSL_CERT_FILE=str(mail_server.ca),
    )
    client = server.client()

    asked = client.post("/api/sign-in/codes", json={"email": "real@example.com"})

    assert asked.status_code == 201
    [raw] = mail_server.mailbox.messages
    message = message_from_bytes(raw, policy=policy.default)
    assert message["To"] == "real@example.com"
    assert message["From"] == "Waypoint <waypoint@example.com>"
    body = message.get_body()
    assert body is not None
    found = re.search(r"\b\d{8}\b", body.get_content())
    assert found is not None
    assert found.group() not in server.log.read_text()
    response = client.post(
        "/api/sign-in", json={"challenge": asked.json()["challenge"], "code": found.group()}
    )
    assert response.status_code == 200
    # Out of reach of scripts, plain HTTP and other sites.
    attributes = response.headers["Set-Cookie"].lower().split("; ")
    assert {"httponly", "secure", "samesite=lax", "path=/"} <= set(attributes)


def test_a_failed_email_is_reported(start_server: StartServer) -> None:
    server = start_server(
        WAYPOINT_SMTP_URL=f"smtps://user:{quote(PASSWORD, safe='')}@127.0.0.1:1",
        WAYPOINT_EMAIL_FROM="waypoint@example.com",
    )

    response = server.client().post("/api/sign-in/codes", json={"email": "real@example.com"})

    assert response.status_code == 503
    assert PASSWORD not in server.log.read_text()


def test_a_public_server_does_not_start_without_a_mail_server(server_env: dict[str, str]) -> None:
    result = subprocess.run(
        [sys.executable, "-c", "from waypoint_server.app import create_app; create_app()"],
        env={**server_env, "WAYPOINT_LOCAL": ""},
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode != 0
    assert "WAYPOINT_SMTP_URL is not set" in result.stderr
