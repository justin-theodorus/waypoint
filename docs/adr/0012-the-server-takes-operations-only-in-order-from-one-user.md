# The server takes operations only in order, and each replica from one user

The server stores an operation only if it already has the earlier operations of that replica and the ones it refers to. The core would hold such an operation instead (it cannot know what is still on its way), but a working replica always sends in order, and two faulty ones that refer to each other would stay held on every replica forever.

The first stored operation of a replica binds its ID to that user on that trip, and operations by anyone else under it are rejected. Checking only the author is not enough: a member could take another replica's next sequence number under their own name, and the two would then disagree for good about what that operation was.

## Consequences

The first operation in a message that cannot be stored also stops the rest of it, since they come after it. Those before it are kept. An operation that its author had no right to make, or that no longer fits on the trip (ADR 0034), is reported as rejected (ADR 0004), and one that no working replica sends as refused.

If storing fails, the server cannot know whether the operations were stored, so it closes every connection to the trip, on every server, and all replicas catch up again.

For an ID that is already stored, the server acknowledges again and keeps the first operation, without comparing the two. Only a faulty replica uses an ID twice.

Stored operations can be read back in an order in which each comes after what it depends on, so nothing that a replica receives in a catch-up has to be held.
