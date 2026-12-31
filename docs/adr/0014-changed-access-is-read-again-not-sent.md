# Changed access is read again, not sent

When an owner changes a role or removes a member, the part of the server that holds the connections is told only that this person's access to this trip may have changed. It then reads the role from Postgres again for each open connection of theirs, and tells it the new role, or closes it if there is none.

A notice that carried the new role could overtake another one, or arrive while a replica is still joining, and leave a connection with a role that is no longer true. Reading again always ends with the current one, whatever the order of the notices, and repeating a notice does no harm.

## Consequences

If Postgres cannot answer, the server closes the connections, because access is checked anyway when a replica comes back.

The notice is sent even if the change seems to have failed, because Postgres may have stored it all the same. An owner can also repeat a removal to send it again.

The notice also goes to every other server (ADR 0007). It may get lost on the way, which would let a former member keep receiving operations, so each server also reads the roles of everyone connected again every few seconds (ADR 0017). What former members send is rejected on arrival in any case (ADR 0004).

The board also keeps the last role it heard in the browser, so that a viewer who opens the trip without a connection still gets a read-only board, and an editor can carry on. That copy only decides what the board offers. A role that changed meanwhile arrives with the next catch-up, and what is no longer allowed is rejected.
