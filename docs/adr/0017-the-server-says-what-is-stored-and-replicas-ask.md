# The server says what is stored, and replicas ask for the rest

Messages between servers go through one Redis channel and may get lost (ADR 0007). So every few seconds each server reads the version vectors of the trips it has open from Postgres, in one query, and tells each replica if that has changed. A replica that lacks something answers with its own version vector and gets the missing operations from Postgres.

The comparison could have ended at the server, which would then need to know what each of its connections has received. Asking the replica also finds what got lost anywhere else on the way, and costs nothing when nothing is missing. The server starts it rather than the browser, because browsers slow down the timers of pages in the background, and because the server must not rely on a replica to notice that its user was removed. In the same round the server reads the roles again and applies any change that it was not told about (ADR 0014). It also closes connections whose session is over (ADR 0035).

All trips share one channel. A channel per trip would spare a server the messages of trips it does not have open. But it would have to be subscribed before each catch-up is read, so every first visit to a trip would wait for Redis or miss messages.

## Consequences

Without Redis, operations are accepted as before, and members on other servers get them, a changed role or a removal within one interval, 5 seconds by default. Only signing in needs Redis, for its rate limits. The health check therefore reports Redis but fails only without Postgres.

A replica may ask only once each time it is told something. Otherwise a faulty one could have the whole history sent to it again and again.

A server never waits for Redis before it acknowledges. If Redis is slow, a limited number of messages wait, and further ones are dropped.

Every server reads every message, which limits how far adding servers helps. The load test shows where that limit is.

A server that cannot reach Postgres skips the comparison and keeps its connections, because closing them all at every short outage would bring everyone back at once. If it also missed the notice of a removal, that person keeps receiving operations until Postgres answers again.

A message names the trip and what to do in its room: relay a text, close the room, or check someone's access again. The only other one names a session that has ended. A server ignores what it cannot read, so servers of two versions can run side by side during an update.
