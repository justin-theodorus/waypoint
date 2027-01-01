# The browser saves a change before showing or sending it

The board keeps each trip in IndexedDB as its operations, with a second list of those that are pending. A change reads the last sequence number, makes its operations and saves them in one transaction, which has reached the disk before anything is shown or sent. Showing a change first would save a few milliseconds. But another tab may take the same sequence number meanwhile, and the operations would need new IDs after people had seen them and built on them.

A browser profile has one replica at a time. It is retired when its storage is lost, when one of its operations is rejected (ADR 0004), when its user signs out and when another user signs in. Signing out deletes what was pending (ADR 0035). What a replica that was retired for another reason left pending on other trips, or for the user who was signed in before, is still sent under its old ID when that user is back. Those operations were made while the ID was in use, so sending them does not reuse it.

## Consequences

A change is made against the trip as it is in the replica at that moment, which may be newer than what the screen showed.

The answer to a hello says which operations the server has. A replica that never heard an acknowledgement learns from it what was stored, and sends only the rest.

The hello says whose replica it is. When someone else has signed in, the server turns it away. Otherwise it would reject what the first user left pending, and the board would then discard it.

A user's trips stay in the browser when someone else signs in there without the first user signing out, because they may include pending operations. The board shows them only to that user, but anyone who can inspect the browser profile can read them. Signing out deletes them (ADR 0035).
