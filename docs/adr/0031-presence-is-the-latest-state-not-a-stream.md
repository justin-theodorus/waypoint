# Presence is the latest state, not a stream

Presence is who is on a trip right now, which day or stop they are on, and where their pointer is. It is not part of the trip, so it is no operation and is never stored. Only the latest of it matters, so it never waits in line behind older presence.

A replica says where its user is when that changes. The server keeps the last word of each connection, and at most ten times a second tells everyone on the trip what is new since it last told them. If a connection is slow, what waits for it is replaced and does not pile up. So it does not count toward what may wait before a slow connection is closed (ADR 0026). The servers tell each other the same way, with everyone they have on a trip in one message. It has a queue and a Redis channel of its own, so it can neither hold up the operations nor push them out.

Relaying each message as it comes, as for operations, would have been simpler. But then ten people who move their pointers cause a hundred times as many messages as one, and a lost message would leave someone in the wrong place until they move again.

People also have to disappear without saying so. Every five seconds the server asks each connection whether the user is still there, and forgets whoever does not answer three times in a row. The server asks because browsers slow down the timers of hidden pages, but still answer messages. It also repeats to the other servers who is there. A server that is not heard for as long is forgotten, with everyone on it, and one that missed a message is right again after the next.

## Consequences

Someone whose connection is lost stays in the list for up to 20 seconds. Someone who leaves the page or is removed from the trip is gone at once. `WAYPOINT_PRESENCE_CHECK_SECONDS` changes how often the server asks.

What a replica sends has no user in it, and what it gets is a list of the people who moved and the connections that are gone. The server says who someone is, from their session, by their user ID only. It also takes away the pointer of a viewer and what they claim to move, by the role that the connection has at that moment (ADR 0014).

Someone with several devices has several connections, and the board shows them once, on the day or stop where they moved last by the clocks of the servers. More than ten connections of one user are not shown, because every one of them makes a trip more costly to relay. The tabs of one browser have one connection (ADR 0018), and the tab that has it speaks for the one used last.

Only a connection that has said where its user is hears of others and is shown to them. So the short connections that keep copies of other trips up to date are not visits, and an app from before this change never gets a message it cannot read. The catch-up says that the server takes presence, because one from before this change would end the connection.

A pointer is sent as parts of the width and height of the day or stop it is over, and drawn on the same day or stop, wherever that is on another screen. A finger has no pointer. Someone on a phone is on the stop they tapped or opened, or on the day in the middle of their screen. Someone who looks at another part of the trip, such as its expenses, is on the trip but on no day or stop.
