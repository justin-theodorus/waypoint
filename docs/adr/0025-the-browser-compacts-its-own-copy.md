# The browser compacts its own copy

A replica that is always up to date never gets a snapshot from the server (ADR 0016), and its copy of a trip would grow with every operation. So the browser makes a snapshot itself, with the TypeScript core, once it has saved 500 operations that are not pending. It then deletes the operations that the snapshot covers. Asking the server for a snapshot instead would need a new message and send again what the browser has already. A snapshot that comes from the server anyway replaces what it covers in the same way.

The snapshot is made in one transaction from what is saved, and not from what the tab has in memory, because another tab may have saved more. If the browser dies in the middle, everything is as it was before.

Pending operations are left out of it and are never deleted by it. They may still be rejected or get new timestamps (ADR 0023), and nothing could take them out of a snapshot again.

## Consequences

The last operation that was made in this browser stays next to the snapshot that covers it. Before each change, a tab looks for later operations of its own replica than it knows, and only at their keys, because reading a snapshot each time would take too long. Without that one operation, a tab that has not heard of the snapshot would use a sequence number twice, and the replicas would never agree again. For simplicity the last operation of every other replica stays too, if the browser had saved it.

The snapshot here and one from the server can each cover something that the other does not. The core combines the two into one that covers both, because the browser has the operations nowhere else.

The browser can no longer list the operations that its snapshot covers. A tab that lacks some of them gets the snapshot too, and history comes from the server.

Compacting reads the whole saved copy, which takes longer the longer the trip is. It happens after a message from the server has been handled and shown, and not while offline. The benchmark in `board/src/benchmark` shows how long it takes.
