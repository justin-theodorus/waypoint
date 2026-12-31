"""Uvicorn's WebSocket protocol, but without waiting for readers that have stalled (ADR 0023)."""

import asyncio
from collections.abc import Callable

from starlette.websockets import WebSocket
from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol

STALL_TIMEOUT_SECONDS = 20
_CUT_OFF = "waypoint.cut_off"


class CuttableProtocol(WebSocketsSansIOProtocol):
    """Drops a connection together with everything that waits to be sent on it, when it has to.

    Uvicorn only closes one after sending all of that, which a stalled reader never lets it do.
    """

    _cutting_off: asyncio.TimerHandle | None = None

    async def run_asgi(self) -> None:
        self.scope["extensions"] = {
            **(self.scope["extensions"] or {}),
            _CUT_OFF: {"after": self._cut_off_after},
        }
        await super().run_asgi()

    def _cut_off_after(self, seconds: float) -> None:
        if not self.disconnected:
            self._schedule(seconds, self.transport.abort)

    def keepalive_timeout(self) -> None:
        super().keepalive_timeout()
        # The ping may only have been stuck behind a long catch-up.
        if self._cutting_off is None:
            self._cut_off_if_stalled(None)

    def _cut_off_if_stalled(self, unsent_before: int | None) -> None:
        unsent = self.transport.get_write_buffer_size()
        if unsent_before is not None and unsent >= unsent_before:
            self.transport.abort()
        else:
            self._schedule(STALL_TIMEOUT_SECONDS, self._cut_off_if_stalled, unsent)

    def _schedule(self, seconds: float, call: Callable[..., None], *args: object) -> None:
        self._cancel()
        self._cutting_off = self.loop.call_later(seconds, call, *args)

    def _cancel(self) -> None:
        if self._cutting_off:
            self._cutting_off.cancel()

    def connection_lost(self, exc: Exception | None) -> None:
        self._cancel()
        super().connection_lost(exc)

    def handle_ping(self) -> None:
        if self.writable.is_set():
            super().handle_ping()
        else:
            # Answers would pile up. The next ping gets one again.
            self.conn.data_to_send()


def cut_off_after(websocket: WebSocket, seconds: float) -> None:
    """Drop the connection if it is still there by then, whatever is left to send."""
    websocket.scope["extensions"][_CUT_OFF]["after"](seconds)
