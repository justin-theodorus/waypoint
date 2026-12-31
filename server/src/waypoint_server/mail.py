import asyncio
import logging
import smtplib
import ssl
from collections.abc import Awaitable, Callable
from email.message import EmailMessage

from waypoint_server.settings import SmtpSettings

SMTP_TIMEOUT_SECONDS = 10

logger = logging.getLogger(__name__)

type SendCode = Callable[[str, str], Awaitable[None]]


class MailError(Exception):
    pass


def code_sender(smtp: SmtpSettings | None) -> SendCode:
    if smtp is None:
        return _log_code

    async def send_code(email: str, code: str) -> None:
        try:
            await asyncio.to_thread(_send, smtp, _message(smtp.sender, email, code))
        except (OSError, smtplib.SMTPException) as error:
            raise MailError(f"could not send a sign-in code: {error!r}") from error

    return send_code


async def _log_code(email: str, code: str) -> None:
    logger.info("Sign-in code for %s: %s", email, code)


def _message(sender: str, email: str, code: str) -> EmailMessage:
    message = EmailMessage()
    message["From"] = sender
    message["To"] = email
    message["Subject"] = "Your Waypoint sign-in code"
    message.set_content(
        f"Your sign-in code is {code}\n\n"
        "Type it into Waypoint, where you asked for it. "
        "If you did not ask for it, you can ignore this email.\n"
    )
    return message


def _send(smtp: SmtpSettings, message: EmailMessage) -> None:
    with smtplib.SMTP_SSL(
        smtp.host,
        smtp.port,
        timeout=SMTP_TIMEOUT_SECONDS,
        context=ssl.create_default_context(),
    ) as connection:
        connection.login(smtp.username, smtp.password)
        connection.send_message(message)
