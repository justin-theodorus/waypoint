"""Takes the traces of servers that a test starts, in place of Tempo."""

import contextlib
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

TIMEOUT_SECONDS = 10


@dataclass(frozen=True)
class CollectedSpan:
    name: str
    # The random ID of the server.
    server: str
    trace_id: str
    span_id: str
    parent_id: str
    # What went wrong, or None.
    error: str | None
    seconds: float


@dataclass
class TraceCollector:
    url: str = ""
    spans: list[CollectedSpan] = field(default_factory=list)
    # As they came, to look for anything private in all of it.
    bodies: list[bytes] = field(default_factory=list)

    def env(self, ratio: float = 1) -> dict[str, str]:
        """What makes a server send its traces here, and soon."""
        return {
            "WAYPOINT_TRACES_URL": self.url,
            "WAYPOINT_TRACE_RATIO": str(ratio),
            "OTEL_BSP_SCHEDULE_DELAY": "50",
        }

    def wait_for_trace(self, span_count: int) -> list[CollectedSpan]:
        """All spans of the only trace, once there are this many."""
        spans = self.wait_until(lambda spans: len(spans) >= span_count)
        assert len({span.trace_id for span in spans}) == 1, spans
        return spans

    def wait_until(self, is_done: Callable[[list[CollectedSpan]], bool]) -> list[CollectedSpan]:
        deadline = time.monotonic() + TIMEOUT_SECONDS
        while not is_done(spans := list(self.spans)):
            if time.monotonic() > deadline:
                pytest.fail(f"these spans are not enough: {spans}")
            time.sleep(0.02)
        return spans

    def take(self, body: bytes) -> None:
        self.bodies.append(body)
        for resource in ExportTraceServiceRequest.FromString(body).resource_spans:
            [server] = [
                each.value.string_value
                for each in resource.resource.attributes
                if each.key == "service.instance.id"
            ]
            for span in (span for scope in resource.scope_spans for span in scope.spans):
                has_failed = span.status.code == span.status.STATUS_CODE_ERROR
                self.spans.append(
                    CollectedSpan(
                        name=span.name,
                        server=server,
                        trace_id=span.trace_id.hex(),
                        span_id=span.span_id.hex(),
                        parent_id=span.parent_span_id.hex(),
                        error=span.status.message if has_failed else None,
                        seconds=(span.end_time_unix_nano - span.start_time_unix_nano) / 1e9,
                    )
                )


def paths(spans: list[CollectedSpan]) -> list[str]:
    """Each span under those it belongs to, sorted."""
    by_id = {span.span_id: span for span in spans}

    def path_to(span: CollectedSpan) -> str:
        if not span.parent_id:
            return span.name
        return f"{path_to(by_id[span.parent_id])} > {span.name}"

    return sorted(map(path_to, spans))


@contextlib.contextmanager
def run_trace_collector() -> Iterator[TraceCollector]:
    collector = TraceCollector()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            collector.take(self.rfile.read(int(self.headers["Content-Length"])))
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        collector.url = f"http://127.0.0.1:{server.server_port}/v1/traces"
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield collector
        finally:
            server.shutdown()
            thread.join()
