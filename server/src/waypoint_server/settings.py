import os
from dataclasses import dataclass, field
from urllib.parse import unquote, urlsplit

SMTPS_PORT = 465
CODE_LIFETIME_SECONDS = 10 * 60
# Long enough that a person rarely has to sign in while travelling.
SESSION_LIFETIME_SECONDS = 90 * 24 * 60 * 60

# How long someone may miss what a lost message between servers was about.
COMPARE_INTERVAL_SECONDS = 5

# Leaves a server time for those who are already connected.
CONNECTIONS_PER_SECOND = 100

PING_SECONDS = 20

# How often to ask everyone on a trip whether they are still there.
PRESENCE_CHECK_SECONDS = 5


@dataclass(frozen=True)
class SmtpSettings:
    host: str
    port: int
    username: str
    password: str = field(repr=False)
    sender: str


@dataclass(frozen=True)
class Address:
    host: str
    port: int


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    redis_url: str = field(repr=False)
    # None prints sign-in codes to the log instead of sending them. Local setups only.
    smtp: SmtpSettings | None
    code_lifetime_seconds: int
    session_lifetime_seconds: int
    secure_cookies: bool
    compare_interval_seconds: int
    connections_per_second: int
    # How often to ping a replica, and how long it may then take nothing.
    ping_seconds: int
    presence_check_seconds: int
    # None serves no metrics.
    metrics_address: Address | None
    # Where a collector takes traces over OTLP. None traces nothing.
    traces_url: str | None
    # The share of traces to send, from 0 to 1.
    trace_ratio: float


def load_settings() -> Settings:
    is_local = os.environ.get("WAYPOINT_LOCAL") == "1"
    return Settings(
        database_url=_required("WAYPOINT_DATABASE_URL"),
        redis_url=_required("WAYPOINT_REDIS_URL"),
        smtp=_smtp(is_local),
        code_lifetime_seconds=_whole_number(
            "WAYPOINT_CODE_LIFETIME_SECONDS", CODE_LIFETIME_SECONDS
        ),
        session_lifetime_seconds=_whole_number(
            "WAYPOINT_SESSION_LIFETIME_SECONDS", SESSION_LIFETIME_SECONDS
        ),
        secure_cookies=not is_local,
        compare_interval_seconds=_whole_number(
            "WAYPOINT_COMPARE_INTERVAL_SECONDS", COMPARE_INTERVAL_SECONDS
        ),
        connections_per_second=_whole_number(
            "WAYPOINT_CONNECTIONS_PER_SECOND", CONNECTIONS_PER_SECOND
        ),
        ping_seconds=_whole_number("WAYPOINT_PING_SECONDS", PING_SECONDS),
        presence_check_seconds=_whole_number(
            "WAYPOINT_PRESENCE_CHECK_SECONDS", PRESENCE_CHECK_SECONDS
        ),
        metrics_address=_address("WAYPOINT_METRICS_ADDRESS"),
        traces_url=_http_url("WAYPOINT_TRACES_URL"),
        trace_ratio=_ratio("WAYPOINT_TRACE_RATIO"),
    )


def _smtp(is_local: bool) -> SmtpSettings | None:
    if is_local and not os.environ.get("WAYPOINT_SMTP_URL"):
        return None
    url = _required("WAYPOINT_SMTP_URL")
    parts = urlsplit(url)
    if parts.scheme != "smtps" or not (parts.hostname and parts.username and parts.password):
        # The value holds a password, so it stays out of the message.
        raise RuntimeError("WAYPOINT_SMTP_URL must look like smtps://user:password@host:465")
    return SmtpSettings(
        host=parts.hostname,
        port=parts.port or SMTPS_PORT,
        username=unquote(parts.username),
        password=unquote(parts.password),
        sender=_required("WAYPOINT_EMAIL_FROM"),
    )


def _whole_number(name: str, default: int) -> int:
    value = os.environ.get(name)
    if not value:
        return default
    if not value.isdecimal() or int(value) == 0:
        raise RuntimeError(f"{name} must be a whole number above zero")
    return int(value)


def _address(name: str) -> Address | None:
    value = os.environ.get(name)
    if not value:
        return None
    parts = urlsplit(f"//{value}")
    try:
        host, port = parts.hostname, parts.port
    except ValueError:
        host, port = None, None
    if host is None or port is None:
        raise RuntimeError(f"{name} must look like 127.0.0.1:9464")
    return Address(host, port)


def _http_url(name: str) -> str | None:
    value = os.environ.get(name)
    if not value:
        return None
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise RuntimeError(f"{name} must look like http://127.0.0.1:4318/v1/traces")
    return value


def _ratio(name: str) -> float:
    value = os.environ.get(name) or "1"
    try:
        ratio = float(value)
    except ValueError:
        ratio = -1
    if not 0 <= ratio <= 1:
        raise RuntimeError(f"{name} must be a number from 0 to 1")
    return ratio


def _required(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"{name} is not set")
    return value
