# Snapshots are built by another process

The server keeps the newest snapshot of each trip in Postgres. It builds a new one when 500 operations have come since the last, also when it finds this while someone opens the trip. The build runs as a command of its own, `waypoint-server build-snapshot`, which reads the last snapshot and the operations after it. Reading a long trip with the Python core takes a while, and in a thread it would still compete with the connections for the interpreter, so everyone editing on that server would wait.

Each build starts from the last snapshot, and only one at a time runs for a trip. So a snapshot never covers less than an earlier one, which replicas rely on when they replace theirs.

## Consequences

A replica gets the snapshot if it lacks at least 500 of the operations that the snapshot covers, and at least as many as the snapshot holds. Otherwise the operations alone are less work. Trips with a short history have no snapshot, because they do not need one.

With the snapshot come all operations after it, whether or not the replica has some of them, so the two together are always a complete trip.

A build that fails is tried again when someone opens the trip, or after another 500 operations. Until then replicas get more operations, but miss nothing.

Snapshots can be deleted at any time and are built again when someone opens the trip. That is also the way to change what they hold.
