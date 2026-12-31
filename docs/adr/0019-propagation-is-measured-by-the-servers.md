# Propagation is measured by the servers

Propagation latency runs from when a server has read operations from their author's connection until a server has sent them to another connection on the trip. Each message counts once for every connection that gets it. If the two connections are on different servers, the time when they were read travels with the message through Redis, and the receiving server measures.

It does not start at the author's screen or end at the other one, because that would compare the clocks of two people's devices, which may be minutes apart. The load test measures the whole way, from one clock.

## Consequences

A server reads one message at a time from each connection, so one that waits behind another from the same author is measured only from its turn. Under heavy load the true latency is higher, which the load test shows.

Two servers on different machines also have two clocks, so what goes through Redis is only as exact as their synchronization. The two paths are therefore measured separately. A negative time counts as zero.

Operations that a member gets from Postgres are not measured: those in a catch-up, and those that the comparison finds after a message between servers got lost (ADR 0017). While Redis is down, members on other servers wait seconds, and the measurement for that path stops instead of rising. How many operations came from Postgres is counted instead, by why the replica lacked them.

A server cannot tell a replica that lost its connection from one that is opened again, and one that has just started cannot know who was connected before. So the replica says in its hello whether it is coming back, and reconnects count only as well as replicas tell the truth.

A reconnect is when the tab that lost its connection gets it back. When another tab takes the connection over (ADR 0018), that does not count, because mostly nobody lost anything: the user has only switched tabs. If the connection was lost at that very time, the count is one too low.

Metrics never name a user or a trip, also not by ID, so nothing can be read from them about one trip. They are served on a port of their own, because a path next to the API would be public through any proxy that is not told to hold it back.
