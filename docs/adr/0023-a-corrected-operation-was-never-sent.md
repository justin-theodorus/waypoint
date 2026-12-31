# A corrected operation was never sent

A replica re-stamps a pending operation only if nobody else can have it (ADR 0001). Otherwise the author would keep one timestamp and everyone else another, and their trips could differ for good. An acknowledgement can get lost, and an operation can still be on its way when the replica connects again, so "not acknowledged" does not mean "not sent". We tell the cases apart like this:

1. The server's answer to a hello says which operations it has. Those are stored and are never changed.
2. Of the others, only those more than a minute ahead of the server's clock are changed. The app never sends an operation while it is that far ahead, and the server's clock only goes forward, so none of these was ever sent.
3. Everything else may be on its way. It is sent again as it is, and the server keeps whichever copy comes first (ADR 0012), because they are the same.

So the timestamp itself says whether an operation may have been sent. Nothing else has to be saved for each one, which would cost a write before every message and could get lost in a crash.

A tab that slept may read its answer only after another tab took over and sent something. By that old answer, what was sent can seem too far ahead and not stored. The browser therefore saves the server's time of each catch-up, and an answer with an earlier time corrects nothing. The tab connects again.

An operation that is too far ahead gets the time at which it was really made, going by how far the clock here is ahead now, less what was already taken off when it was made. It always comes after what the replica had seen, and otherwise never after the server's time. Giving it the server's time would let a change from this morning win over one that someone else made at noon. The delay of the server's answer does not count as a wrong clock.

The browser corrects the operations and saves how far its clock is ahead in one transaction, before anything is sent. A change to the trip made afterwards uses the corrected clock, in every tab and also offline. This is saved for each trip, because each is corrected at its own catch-up. If the browser stops before the transaction is done, nothing was sent and the next connection does it again. If it stops afterwards, only the new timestamps are left.

## Consequences

Each correction gives the saved copy of the trip a new ID, which tabs add to what they tell each other (ADR 0018). A tab that has another copy than the saved one reads it again before it changes, shows or sends anything more.

If someone sets their clock while they are connected, a change may be too far ahead again. The app then does not send it, but connects again and corrects it.

An operation that is less than a minute ahead stays as it is. It can win over a change that someone else made up to a minute later.

A clock that is slow is not corrected. Its operations are accepted with their early timestamps, and win only over what the replica had seen.

When someone puts a fast clock right, their changes would get times that are too early until the next catch-up. The browser notices this if the clock shows less than it did at the last catch-up. If it was put right after a longer time than it was ahead, it does not notice.

The clocks of the servers must agree and must not be set back by more than moments, as time synchronization ensures. Otherwise an operation could be on its way to one server and too far ahead for another.
