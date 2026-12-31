import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    redis_url: str


def load_settings() -> Settings:
    return Settings(
        database_url=_required("WAYPOINT_DATABASE_URL"),
        redis_url=_required("WAYPOINT_REDIS_URL"),
    )


def _required(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"{name} is not set")
    return value
