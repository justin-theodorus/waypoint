# Traces start where a server receives operations

A trace follows one message with operations: a server accepts it, checks it, persists it, acknowledges it to the author and sends it to every other member, also those on other servers. The message that goes through Redis carries the trace context, so that all servers add to one trace.

The trace starts when a server has read the message from its author's connection, not in the browser. A browser would have to send its spans to a public address, and its clock may be minutes off, so its part would not line up with the rest. The network between browsers and servers and the time that an operation was pending are therefore missing, as in the propagation latency (ADR 0019). The load test measures the whole way.

The server that accepts the operations decides whether they are traced, and the others follow. If each decided by itself, sampling would leave traces with gaps.

## Consequences

If a message between servers gets lost, members get the operations from Postgres (ADR 0017), and no trace shows that. The operations would have to be stored with their trace context, and one read may return hundreds of them, from as many traces. If the message could not be handed to Redis, that step of the trace has failed. If it got lost after that, the steps on the other server are missing, which looks the same as when nobody there has the trip open. How many operations took this way is a metric.

A step that sends to a connection ends when the server has sent, not when the replica has received. For a connection that ended before that, there is no step.

Traces name no user, replica or trip, also not by ID, so nobody can look up the trace of a certain operation. They are found by time and duration instead. A step that failed says only what kind of error it was, because the text of a database error may quote what was stored.

FastAPI can trace every request by itself, with its address, and some addresses hold the ID of a trip. That is turned off, whatever the environment says.

Tracing is off without an address to send traces to. If nothing answers there, traces are dropped, and operations do not wait for them.
