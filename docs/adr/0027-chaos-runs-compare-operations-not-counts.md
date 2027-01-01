# Chaos runs compare every operation, and a fault that does not strike fails

The chaos tests (`server/chaos`) break a stack while simulated members edit one trip, and then check it. A simulated member is the Python core on the real protocol, and behaves like the board: it saves what it makes before it sends it, sends again what was not acknowledged, and waits between attempts as the board does. It keeps its own list of what the server acknowledged. Asking the server afterwards what it had acknowledged would hide exactly the loss that we look for.

At the end, everyone comes back and has to get everything. Then every operation is looked up in Postgres by its ID and compared with what its member made. Equal counts could hide one that was lost and another that was stored twice. The trip that each member reads must be the one that the operations in Postgres make, and so must the trip of a new replica. Comparing members only with each other would miss a mistake that all of them share.

A run also fails if a fault did not strike. Each must leave its sign: members lost connections, every connection that the servers had to Postgres ended, servers logged that messages to each other got lost, or a member waited longer for an answer. Lost connections of members do not show that Postgres was away. If a health check is the first to find that, the server replaces its connections, operations only wait, and nobody is disconnected (ADR 0029). Somebody must have edited meanwhile, and somebody offline. Otherwise a scenario that has stopped breaking anything would pass forever. Unexpected errors in the logs of the servers fail it too.

With Docker Compose, Toxiproxy sits on all three routes (ADR 0029 has the runs on Kubernetes): from members to the servers, and from the servers to Postgres and to Redis. Lost answers of Postgres are the hardest case, because an operation may then be stored although storing seemed to fail (ADR 0012).

## Consequences

Every round starts with a new trip. Members read the whole trip before each change, as the board does, and on one trip they would slow down over a long run until they, and not the servers, were the limit.

Servers and databases are ended with SIGKILL, as in a crash of the process. The machine goes on, so this does not show that data survives a power failure. For that we rely on Postgres, which flushes each commit to the disk by default.

The seed repeats the random changes of each member, but not the timing, so a failure may need several runs to show again. The logs of all containers are kept next to the report.

The runs need a whole stack, so they are not part of `scripts/check.sh`. CI does a short one in a job of its own.
