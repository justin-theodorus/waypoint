# A deleted trip has no members

Deleting a trip revokes its invites and removes everyone from it, the owner included, in one transaction. Nobody can then list it, open it or send operations to it, because every request and every connection already asks for a role (ADR 0008). Its operations stay in Postgres (ADR 0006).

The trip could have been marked as deleted instead. Then every query about access would have to look at that mark, and a single one that forgets it would show a deleted trip to its members. Without members there is nothing to forget. Open connections end in the same way as after a removal, on every server and also when the notice gets lost (ADRs 0014 and 0017).

## Consequences

The server tells members of a deleted trip the same as people who were removed or were never on it. So their browsers do the same too: they list what was still pending and delete their copy (ADR 0004).

Nothing records who was on the trip. An operator can bring its operations back, but has to add the people again.
