"""Who is on each trip right now, and on which day or stop. It is never stored (ADR 0031)."""

import asyncio
import json
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass

from waypoint_server.members import EDITING_ROLES, Role
from waypoint_server.server_link import ServerLink
from waypoint_server.users import User

# However often people move, nobody hears of it more often than this.
RELAY_INTERVAL_SECONDS = 0.1
# Someone who does not answer this many checks in a row is no longer there.
CHECKS_UNTIL_GONE = 3

# What the others are shown of each person, by the ID of their connection.
type People = Mapping[str, Mapping[str, object]]


@dataclass(frozen=True)
class Target:
    """A day or a stop."""

    type: str
    id: Mapping[str, object]


@dataclass(frozen=True)
class Pointer:
    """A point on the place, as parts of its width and height."""

    x: float
    y: float


@dataclass(frozen=True)
class Presence:
    place: Target | None
    dragging: Target | None
    pointer: Pointer | None

    def shown_as(self, user: User, role: Role) -> dict[str, object]:
        """What the others are shown. A viewer has no pointer and drags nothing."""
        shown = asdict(self if role in EDITING_ROLES else Presence(self.place, None, None))
        return {"user_id": user.id, **shown}


class PresenceNews:
    """What one replica has yet to hear about the others.

    Only the latest counts, so nothing piles up for a slow one.
    """

    def __init__(self, connection_id: str) -> None:
        self._connection_id = connection_id
        self._people: People = {}
        # None until the first message, which also tells a replica that nobody else is there.
        self._told: People | None = None
        self._is_check_due = False

    def show(self, people: People) -> None:
        self._people = people

    def check(self) -> None:
        self._is_check_due = True

    def take(self) -> list[str]:
        """The messages to send now, which are only about what is new."""
        messages: list[dict[str, object]] = []
        told = self._told or {}
        changed = [
            {"id": each, **person}
            for each, person in self._people.items()
            if person != told.get(each) and each != self._connection_id
        ]
        left = [each for each in told if each not in self._people and each != self._connection_id]
        if changed or left or self._told is None:
            messages.append({"type": "presence", "people": changed, "left": left})
        if self._is_check_due:
            messages.append({"type": "presence_check"})
        self._told = self._people
        self._is_check_due = False
        return [json.dumps(each) for each in messages]


@dataclass(frozen=True)
class Elsewhere:
    people: People
    expires_at: float


class PresenceRelay:
    """Gathers who is on each trip, from this server and the others, and tells everyone.

    Servers tell each other everyone they have on a trip, again at every check. So whatever gets
    lost between them is soon made up for, and a server that died is forgotten.
    """

    def __init__(
        self,
        link: ServerLink,
        check_interval_seconds: int,
        people_here: Callable[[str], People],
        show: Callable[[str, People], None],
    ) -> None:
        self._link = link
        # How long someone, or another server, counts as there without saying so again.
        self.lifetime_seconds = check_interval_seconds * CHECKS_UNTIL_GONE
        self._people_here = people_here
        self._show = show
        # By trip and server, also for trips that nobody here has open yet.
        self._elsewhere: dict[str, dict[str, Elsewhere]] = {}
        # The trips to relay soon, and whether the other servers need to hear of it.
        self._waiting: dict[str, bool] = {}

    def note_change_here(self, trip_id: str) -> None:
        self._relay_soon(trip_id, is_from_here=True)

    def take_from_another_server(self, trip_id: str, server_id: str, people: People) -> None:
        servers = self._elsewhere.setdefault(trip_id, {})
        before = servers.pop(server_id, None)
        if people:
            servers[server_id] = Elsewhere(people, time.monotonic() + self.lifetime_seconds)
        if not servers:
            del self._elsewhere[trip_id]
        if people != (before.people if before else {}):
            self._relay_soon(trip_id, is_from_here=False)

    def repeat(self, trip_id: str) -> None:
        """Tell the other servers again who is here, so that they do not forget them."""
        people = self._people_here(trip_id)
        if people:
            self._tell_servers(trip_id, people)

    def forget_silent_servers(self) -> None:
        now = time.monotonic()
        silent = [
            (trip_id, server_id)
            for trip_id, servers in self._elsewhere.items()
            for server_id, elsewhere in servers.items()
            if elsewhere.expires_at < now
        ]
        for trip_id, server_id in silent:
            self.take_from_another_server(trip_id, server_id, {})

    def _relay_soon(self, trip_id: str, is_from_here: bool) -> None:
        if trip_id not in self._waiting:
            asyncio.get_running_loop().call_later(RELAY_INTERVAL_SECONDS, self._relay, trip_id)
        self._waiting[trip_id] = is_from_here or self._waiting.get(trip_id, False)

    def _relay(self, trip_id: str) -> None:
        here = self._people_here(trip_id)
        if self._waiting.pop(trip_id):
            self._tell_servers(trip_id, here)
        everyone = dict(here)
        for elsewhere in self._elsewhere.get(trip_id, {}).values():
            everyone.update(elsewhere.people)
        self._show(trip_id, everyone)

    def _tell_servers(self, trip_id: str, people: People) -> None:
        self._link.send_latest(
            f"presence {trip_id}", {"type": "presence", "trip_id": trip_id, "people": people}
        )
