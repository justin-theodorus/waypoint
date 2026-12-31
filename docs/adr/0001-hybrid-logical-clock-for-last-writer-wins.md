# Hybrid logical clock for last-writer-wins

Last-writer-wins fields compare hybrid logical clock timestamps (wall time plus a causality-preserving counter), with ties broken by replica ID. A plain Lamport counter tracks how many operations a replica has seen, not when they happened, so a replica that has been offline carries a low counter and loses to older edits from a busy group. Offline travellers are the users Waypoint exists for, so that bias is unacceptable.

## Consequences

A device with a fast clock could win every conflict, so timestamps may run at most one minute ahead of the server. On connecting, a replica re-stamps pending operations beyond that limit before sending them, which is safe because no other replica has seen them. The server refuses any operation still over the limit.
