"""Traces of operations on their way through the servers. docs/operating.md says what they cover.

Nothing here may name a user, a replica or a trip, also not by ID, or hold what is in a trip.
"""

import asyncio
import logging
from collections.abc import AsyncIterator, Iterator, Mapping, Sequence
from contextlib import asynccontextmanager, contextmanager

from opentelemetry import trace
from opentelemetry.context import Context
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import SERVICE_INSTANCE_ID, SERVICE_NAME, Resource
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter, SpanExportResult
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from opentelemetry.trace import (
    INVALID_SPAN,
    NoOpTracer,
    Span,
    SpanKind,
    Status,
    StatusCode,
    Tracer,
)
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

# With its retries, so that a server without a collector still stops soon.
EXPORT_TIMEOUT_SECONDS = 2
NS_PER_SECOND = 1_000_000_000
TRACEPARENT = "traceparent"

logger = logging.getLogger(__name__)
_tracer: Tracer = NoOpTracer()
_propagator = TraceContextTextMapPropagator()


@asynccontextmanager
async def export_traces(url: str | None, ratio: float) -> AsyncIterator[None]:
    """Send this share of the traces to a collector, or trace nothing without one."""
    global _tracer
    if url is None:
        yield
        return
    # With a random ID for this process, and nothing about the machine.
    resource = Resource.create({SERVICE_NAME: "waypoint-server"})
    provider = TracerProvider(
        # The server where a trace starts decides for the others, so that no trace has gaps.
        sampler=ParentBased(TraceIdRatioBased(ratio)),
        resource=resource,
    )
    provider.add_span_processor(BatchSpanProcessor(_Exporter(url)))
    # Not set for the whole process, so that no library adds spans of its own.
    _tracer = provider.get_tracer(__name__)
    logger.info("Traces name this server %s", resource.attributes[SERVICE_INSTANCE_ID])
    try:
        yield
    finally:
        # It waits for the last traces to be sent.
        await asyncio.to_thread(provider.shutdown)


@contextmanager
def start_trace(name: str, started_at: float, **attributes: int) -> Iterator[None]:
    """Trace the block, which began at this time by the wall clock."""
    with _current(
        _tracer.start_span(
            name,
            context=Context(),
            kind=SpanKind.SERVER,
            attributes={f"waypoint.{key}": value for key, value in attributes.items()},
            start_time=round(started_at * NS_PER_SECOND),
        )
    ):
        yield


@contextmanager
def continue_trace(name: str, message: Mapping[str, object]) -> Iterator[None]:
    """Trace the block as part of the trace that another server's message belongs to, if any."""
    traceparent = message.get(TRACEPARENT)
    # A server of an earlier version, or one that does not trace, sends none.
    if not isinstance(traceparent, str):
        yield
        return
    context = _propagator.extract({TRACEPARENT: traceparent}, Context())
    with (
        trace.use_span(trace.get_current_span(context)),
        _current(start_step(name, SpanKind.CONSUMER)),
    ):
        yield


@contextmanager
def trace_step(name: str) -> Iterator[None]:
    """Trace the block as a step of the current trace, if there is one."""
    with _current(start_step(name)):
        yield


def start_step(name: str, kind: SpanKind = SpanKind.INTERNAL) -> Span:
    """Start a step of the current trace, for the caller to end. Without a trace it is nothing."""
    if not trace.get_current_span().get_span_context().is_valid:
        return INVALID_SPAN
    return _tracer.start_span(name, kind=kind)


def trace_context_of(span: Span) -> dict[str, str]:
    """What a message to another server must hold for the trace to go on there."""
    carrier: dict[str, str] = {}
    _propagator.inject(carrier, trace.set_span_in_context(span, Context()))
    return carrier


def fail(span: Span, error: Exception) -> None:
    """Mark a step as failed. Only by the kind of error, because its text may quote a query."""
    span.set_status(Status(StatusCode.ERROR, type(error).__name__))


@contextmanager
def _current(span: Span) -> Iterator[None]:
    with trace.use_span(
        span, end_on_exit=True, record_exception=False, set_status_on_exception=False
    ):
        try:
            yield
        except Exception as error:
            fail(span, error)
            raise


class _Exporter(SpanExporter):
    """Logs only when traces start or stop getting through, not at every attempt."""

    def __init__(self, url: str) -> None:
        self._exporter = OTLPSpanExporter(url, timeout=EXPORT_TIMEOUT_SECONDS)
        logging.getLogger("opentelemetry.exporter.otlp").setLevel(logging.CRITICAL)
        self._gets_through: bool | None = None

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        result = self._exporter.export(spans)
        gets_through = result is SpanExportResult.SUCCESS
        if gets_through != self._gets_through:
            self._gets_through = gets_through
            if gets_through:
                logger.info("Traces get through")
            else:
                logger.warning("Traces get lost, because the collector does not take them")
        return result

    def shutdown(self) -> None:
        self._exporter.shutdown()  # type: ignore[no-untyped-call]
