# Gapless per-replica sequence in operation IDs

An operation's ID is its replica ID plus a sequence number that increases by exactly one per operation on that replica. The clock timestamp is a separate field, used only to pick winners. Reusing the logical clock as the ID looks simpler, but clocks skip values, so a version vector entry of "seen up to 41" could hide a missing operation 5 and the replica would never ask for it.
