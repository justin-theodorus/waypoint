# One tab connects for all of them

The tabs of a browser that have the same trip open share one connection to the server. The tab that holds a lock from the Web Locks API has it, and the browser passes the lock on when that tab closes or crashes. Tabs tell each other over a BroadcastChannel what they saved and what the server sent, so a change shows in all of them also without a network. A shared worker could hold the connection instead, but then it would need the trip, the storage and the queue of changes too, away from the page that shows them.

A lock alone is not enough on a phone, which suspends hidden tabs and leaves them their locks. The visible tab would then wait for a connection that nobody uses. So a tab that becomes visible asks who has the connection, and takes it if that tab is hidden or does not answer within a second. The tab that lost it notices when it runs again, and waits its turn.

## Consequences

Messages between tabs are only the fast way. A tab saves its operations before it tells the others, and a tab that gets the connection first reads what is pending from the storage. So when a tab dies between saving and telling, its operations are still sent. A tab that may have missed something says which operations it has, and the tab with the connection sends it the rest. All of them do so when another tab gets the connection.

The connection of a suspended tab stays open until it wakes up or the server notices. Until then the server sees two from this browser. That does no harm, because the server stores each operation once (ADR 0012).

Switching between tabs moves the connection, which costs a short catch-up.

If an operation is rejected, every tab drops what is pending and says so, because they are one replica. Each reads the list of what was not accepted from the storage (ADR 0004). When the user has lost access, the connected tab deletes the copy and the others stop using it.

Browsers offer locks only over HTTPS and on localhost. Elsewhere every tab connects for itself.

Each trip has a connection of its own, so tabs with different trips do not share one.
