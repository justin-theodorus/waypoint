# Snapshots hold the operations that still matter

A snapshot is a version vector, the latest timestamp the replica had seen and a list of operations: those that made a place in a list, those that added a traveller or an expense, and those that won a last-writer-wins value. Loading one applies them again. Writing out the merged state instead would be smaller, but it would be a second format, to be kept the same in both languages and read in every old version forever. Operations already have such a format, and a new kind of change needs no new part in the snapshot.

## Consequences

Moves that lost are kept, because other places may hang from theirs (ADR 0005). So is every operation that added a traveller or an expense, also a deleted or corrected one, because later operations can refer to it. Superseded values are left out, so history still needs the operations themselves.

The version vector covers every operation the replica had applied, also those that were left out. A replica that started from a snapshot therefore cannot list the earlier operations for another one, and refuses instead of returning only some of them. The other replica needs a snapshot too, or the operations from history.

Held operations are not covered, so they are asked for again.
