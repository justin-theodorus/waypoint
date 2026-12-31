# The server reads trips and keeps every operation

The server runs the Python CRDT core to build snapshots, though it never picks the winner of a conflict. Operations are never deleted from Postgres: snapshots only make joining faster, and only replicas compact their local copies. History has to recover superseded values and deleted stops, and waiting until no replica needs an operation would let one abandoned phone block compaction forever.

## Consequences

End-to-end encryption is ruled out, since the server must read trip contents. Storage per trip only grows, so its size is measured and reported.

The list of trips is read the same way, with the core, so the server has no second copy of a trip's name or dates that could differ.
