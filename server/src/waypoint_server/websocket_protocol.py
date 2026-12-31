"""Uvicorn's WebSocket protocol, but without waiting for readers that have stalled (ADR 0026)."""

import asyncio

from starlette.websockets import WebSocket
from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol

_CUT_OFF = "waypoint.cut_off"


class CuttableProtocol(WebSocketsSansIOProtocol):
    """Drops a connection together with everything that waits to be sent on it, when it has to.

    Uvicorn only closes one after sending all of that, which a stalled reader never lets it do.
    """

    _cutting_off: asyncio.TimerHandle | None = None
    # How much waited to be sent when this last looked.
    _unsent = 0

    async def run_asgi(self) -> None:
        self.scope["extensions"] = {
            **(self.scope["extensions"] or {}),
            _CUT_OFF: {"after": self._cut_off_after},
        }
        await super().run_asgi()

    def _cut_off_after(self, seconds: float) -> None:
        if not self.disconnected:
            self._cutting_off = self.loop.call_later(seconds, self.transport.abort)

    def connection_lost(self, exc: Exception | None) -> None:
        if self._cutting_off:
            self._cutting_off.cancel()
        super().connection_lost(exc)

    def send_keepalive_ping(self) -> None:
        super().send_keepalive_ping()
        self._unsent = self.transport.get_write_buffer_size()

    def keepalive_timeout(self) -> None:
        unsent = self.transport.get_write_buffer_size()
        if unsent != self._unsent and self.ping_timeout is not None:
            # A slow reader is still taking what came before the ping, such as a long catch-up.
            self._unsent = unsent
            self.pong_timer = self.loop.call_later(self.ping_timeout, self.keepalive_timeout)
            return
        super().keepalive_timeout()
        self.transport.abort()

    def handle_ping(self) -> None:
        if self.writable.is_set():
            super().handle_ping()
        else:
            # Answers would pile up. The next ping gets one again.
            self.conn.data_to_send()


def cut_off_after(websocket: WebSocket, seconds: float) -> None:
    """Drop the connection if it is still there by then, whatever is left to send."""
    websocket.scope["extensions"][_CUT_OFF]["after"](seconds)
