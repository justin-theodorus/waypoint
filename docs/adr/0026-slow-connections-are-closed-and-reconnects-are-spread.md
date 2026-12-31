# Slow connections are closed, and reconnects are spread out

A server queues at most about a million characters for one connection, which is thousands of ordinary operations. If more is waiting, the replica reads too slowly. The server drops what is waiting and closes the connection, and the replica catches up when it comes back. Holding messages back instead would make the others on the trip wait, and dropping single ones would leave a gap that only the next comparison finds (ADR 0017).

The catch-up does not count. It can be a whole snapshot, which may be longer than the bound, and a trip like that could otherwise never be opened. There is only one for each connection. A single message is also always accepted when nothing else is waiting.

A server that restarts, or that closes a trip because storing failed (ADR 0012), loses many connections at the same time. Each replica waits for a random time below a limit before it connects again. The limit starts at 2 seconds, doubles with every failure and ends at 30. A connection counts as a success only if it lasted 10 seconds, or a trip that keeps failing would bring everyone back every second or two. When the browser says that the network is back, or when someone looks at the board again, it connects at once. A server that restarts causes neither. Connecting again to correct a wrong clock (ADR 0023) always takes one second and does not count as a failure, because it concerns only one replica.

A server also takes on only so many new connections per second, 100 by default. It answers the rest with status 503 before it asks Postgres anything, so turning one away is cheap. For a replica that is a failure like any other. Queuing them instead would keep people waiting on a server that is busy, while another one may have room.

## Consequences

A stalled reader does not take the closing message either, and Uvicorn would keep the connection, with what was already handed to it, until it does. So `waypoint-server serve` runs Uvicorn with a protocol class of our own. It cuts a connection off five seconds after the server wanted to close it. On a trip where nothing happens, a stalled reader shows only in the pings that it does not answer. Uvicorn would close every connection that does not answer within 20 seconds, but the answer of a slow reader may only be stuck behind a long catch-up. So as long as the replica takes something of what waits for it, it gets another 20 seconds, and it is cut off once it has taken nothing for that long. The system also holds some data for it that the server cannot see. A replica that needs more than 20 seconds for that part is still disconnected, but it gets all of it first. The same command sets the longest message that a server reads. The app does not work properly under the plain `uvicorn` command.

After a long outage it can take half a minute until a board is online again, unless someone looks at it.

The limit is for the whole server, because one for each address or user would not help it after a restart. Someone who connects again and again can therefore use it up for others.

An app that is opened connects briefly to every trip on its list, and all of these count. It does so one after the other, except for trips with pending operations, which it connects to at once. Each of them waits longer whenever it is turned away.
