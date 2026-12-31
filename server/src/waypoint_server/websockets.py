"""How this server speaks WebSocket, and how many connections it takes on (ADR 0021)."""

import time

from starlette.websockets import WebSocket
from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol

# Room for the most operations that a message may have, each as large as it may be.
MAX_MESSAGE_BYTES = 4 * 1024 * 1024
_CUT_OFF = "waypoint.cut_off"


class CuttableProtocol(WebSocketsSansIOProtocol):
    """Lets the app drop a connection together with everything that waits to be sent on it.

    Uvicorn only closes one after sending all of that, which a stalled reader never lets it do.
    """

    async def run_asgi(self) -> None:
        self.scope["extensions"] = {
            **(self.scope["extensions"] or {}),
            _CUT_OFF: {"call": self._cut_off},
        }
        await super().run_asgi()

    def _cut_off(self) -> None:
        if not self.disconnected:
            self.transport.abort()


def cut_off(websocket: WebSocket) -> None:
    """Drop the connection at once, if it is still there."""
    websocket.scope["extensions"][_CUT_OFF]["call"]()


class ConnectionLimit:
    """Admits this many connections per second, and as many at once after a quiet second."""

    def __init__(self, per_second: int) -> None:
        self._per_second = per_second
        self._left = float(per_second)
        self._counted_at = time.monotonic()

    def admits(self) -> bool:
        """Whether there is room for one more, which this then takes."""
        now = time.monotonic()
        earned = (now - self._counted_at) * self._per_second
        self._left = min(self._per_second, self._left + earned)
        self._counted_at = now
        if self._left < 1:
            return False
        self._left -= 1
        return True
