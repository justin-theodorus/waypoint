# The server lists history and the board explains it

The history of a trip is its operations, which Postgres keeps forever (ADR 0012). A browser does not have them all, because it may have started from a snapshot (ADR 0010). So the board asks the server for them page by page, over HTTP, and history needs a connection. The server returns them as they are and does not say which value won, because only the cores resolve conflicts. The board puts them into words, with the names and day numbers of the trip as it is now.

They come in the order in which the cores decide who wins, newest first, and not in the order in which they arrived. Whatever replaced a value is then always newer, so the board has loaded it before it gets to the value itself. That includes a value which arrived late and never won. It is listed below the change that beat it.

## Consequences

A change made offline appears at the time it was made, so it can turn up below changes that people have already read.

The same can happen among the changes that are already loaded. So when the trip changes, the board asks the server for the changes that it does not have yet, and puts each in its place ([ADR 0033](0033-requests-are-refused-and-operations-only-slowed-down.md)).

Every restore is an ordinary change with a new timestamp. Restoring an earlier version of an expense adds a complete new revision. A deletion can be undone at any time. A value can be restored only while the thing it belongs to is on the trip, so what was deleted comes back first.

Moves and votes are listed, but not what replaced them, and they cannot be restored. The board shows where a stop is and lets anyone who can edit move it back, and a vote belongs to its voter.

To say what a restore would bring back, both cores list what is deleted, with every change made to it since.

A browser that shows history needs a version of the app that understands every operation in it.
