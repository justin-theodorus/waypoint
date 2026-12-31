# Changed access is read again, not sent

When an owner changes a role or removes a member, every server is told only that this person's access to this trip may have changed. A server that has open connections of theirs then reads the role from Postgres again. It tells those connections the new role, or closes them if there is none.

A notice that carried the new role could overtake another one, or arrive while a replica is still joining, and leave a connection with a role that is no longer true. Reading again always ends with the current one, whatever the order of the notices, and repeating a notice does no harm.

## Consequences

If Postgres cannot answer, the server closes the connections, because access is checked anyway when a replica comes back.

A lost notice leaves a connection as it was: a former member would keep receiving operations, although theirs are still rejected on arrival (ADR 0004). With several servers, notices need the same kind of safety net as operations have (ADR 0007).
