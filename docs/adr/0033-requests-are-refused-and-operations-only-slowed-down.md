# Requests over a limit are refused, and operations only slowed down

One signed-in user must not be able to slow a server down for everyone else. So there are limits on reading history, on creating trips, on changing the display name and on sending operations. They count by user and not by address, because everyone at home or behind one proxy can share an address. All are far above what someone does by hand. [docs/operating.md](../operating.md#limits) has the numbers.

Whoever reads history, creates trips or changes their name too often gets status 429 and is told how long to wait. This is counted in Redis, for all servers together. Without Redis, trips have to work as before (ADR 0017). So each server then counts by itself, and someone can use the limit once on every server. Refusing everyone would turn an outage of Redis into one of Waypoint, and not counting at all would leave the servers open just when something is wrong. A server waits for Redis for half a second at most, and after a failure leaves it alone for 5 seconds. Sign-in still needs Redis, because its limits protect accounts and not only the servers.

Operations are never refused for coming too fast. That would retire the replica (ADR 0004), and its author would lose work that is in order. Instead the server reads nothing more from the user's connections until they have some of their allowance back. What they send waits in the network and in their browser, where it is pending anyway. Everyone may send 2,000 operations at once, so a thousand made offline arrive without a wait.

Each server counts operations by itself, without Redis. What has to be protected is the time of that server, and its memory answers at once. Asking Redis about every message would make every change slower for everyone. So someone who is connected to several servers may send as much to each.

Someone with many connections could still have a message on each of them stored at the same time, and use up the connections to Postgres. So a server stores the operations of one user one message after another.

## Reading history

A page was made by sorting every operation of the trip. Now an index has the order in which the cores decide who wins (ADR 0030), and a page reads only its own rows. Where most trips are short, Postgres would still choose to sort a long one, so a page is read with sorting turned off for that transaction. The index is on the timestamp inside the operation and on the replica ID compared as plain text. It adds about 130 bytes to each operation. Columns of their own for the timestamp would have been easier to read, but adding them rewrites the whole table while nobody can use it.

The board used to ask again for everything back to the oldest change it had, whenever the trip changed. That grew with every page. Now it keeps the version vector from its first page and asks for what came after it. These changes can belong anywhere, so the board sorts them in, and leaves out what is older than its oldest page. A position in the order of arrival would have been shorter than a version vector. But two operations can be stored in another order than they become visible, and then one would be missed.

No answer has more than about a hundred operations. If more are missing, the board asks again for the rest. If more than about a thousand are, it starts again from the newest page.

## Consequences

Someone who returns with far more than 2,000 pending operations waits: 10,000 take about 80 seconds. Meanwhile others see them arrive bit by bit, and the board says that it is syncing. What they say about where they are, or what they lack, waits behind the operations too.

The answer to a ping also waits there, so a server does not cut off a connection that it is not reading itself (ADR 0026).

A board from before this change still asks for everything back to an operation. It gets the newest hundred and then that operation, so what it has stays and it can go on. Changes that it lacks beyond those hundred are missing until the page is loaded again. It also reads at every change, so it can reach the limit on a very busy trip. Then it says so, and shows what it has.

An open history is brought up to date once a second and not at every change, so a busy trip does not use up the limit.

Nothing can be stored while the migration builds the index, which takes about 3 seconds for a million operations. Servers that are still running wait for that, and lose nothing. Building it without that lock is not possible inside a transaction, which the migrations need to be applied as a whole.
