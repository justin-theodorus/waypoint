# A trip has a largest number of operations

The server stores at most 25,000 operations of a trip. Everyone on a trip has to open all of it, and without a limit it could grow until that is slow for all of them. The board stops at 20,000 and warns from 19,000, so the difference is room for what people did offline: five of them can each come back with 1,000 operations after the board has stopped everyone else.

A real trip stays far below that. Two weeks with ten stops a day, each changed ten times, are about 1,400 operations.

## Why 25,000

A trip of that size still opens in about a second. `scripts/with-services.sh pnpm --filter @waypoint/board measure:open` measures it. These are medians of 9 runs in Chromium 161 on a quiet machine with AWS Graviton4 processors. [measurements.md](../measurements.md#how-long-a-large-trip-takes-to-open) has the slowest runs too, which took up to 2.3 times as long. No phone was measured:

| Trip | Opened for the first time | Opened from the copy in the browser | List of trips |
| --- | --- | --- | --- |
| 10,000 operations on 300 stops | 0.5 s | 0.4 s | 0.1 s |
| 25,000 operations on 300 stops | 0.5 s | 0.3 s | 0.2 s |
| 25,000 operations that only add stops | 1.8 s | 1.6 s | 0.6 s |

The last row is the worst that we tried. The board stops at 500 stops, so it needs a changed app. The list of trips is read from the whole trip, and here the user has only this one.

## Why it counts operations

Every replica already knows how many operations a trip has, also offline and after starting from a snapshot: sequence numbers have no gaps, so it is the sum of the version vector. The server and the board therefore count the same thing without storing anything for it. Bytes would describe the cost better, but a snapshot leaves out operations that no longer matter (ADR 0010), so a board that started from one cannot know how long they were.

## Why a full trip cannot be made smaller

Operations are never deleted (ADR 0006), because replicas and the history need them. Deleting a stop and taking back a vote are operations too, so they add to the trip. Letting only deletions through would not make room, and each of them would use some of what is kept for people who were offline.

So on a full trip the board offers no changes at all. Everyone can still open it and read the plan, the map, the expenses and the history. The owner can still invite people, change roles, remove members and delete the trip, because none of these are operations (ADR 0008). Whoever wants to go on planning makes a new trip.

## How the server stops

Operations that do not fit are rejected like those of someone who may no longer edit (ADR 0004). What came before them in the message stays, and the author finds the rest in the list of what was not accepted, with the reason. The code is still `rejected`, with `"reason": "trip_full"` next to it. Apps from before the limit ignore the reason and do the right thing, but a code that they do not know would stop them.

Two servers must not pass the limit together. While a trip has room, those that store its operations hold a shared lock on its size in Postgres, so they do not wait for each other. Once a transaction would take the trip past half of the limit, it starts again and takes that lock alone, so that it counts what all others have stored. Whatever was being stored under shared locks has to fit in the other half. That is 125 of the longest messages at once, and Postgres accepts 100 connections by default. Taking the lock alone every time would be simpler, but it made ten people on one trip two to three times slower in our measurement.

## Consequences

Past half of the limit, operations of one trip are stored one after the other. A server that loses its network while it stores some would keep everyone else waiting, so Postgres ends its transaction after ten seconds of silence. Only those who add operations wait for each other, so a viewer who sends some again and again holds nobody up.

Any editor can fill a trip with a script, and removing them afterwards does not make room. The server slows them down (ADR 0033), so it takes them some minutes. They could also delete everything on it, but that can be restored.

The limit says nothing about bytes. An operation can have 32 KiB, so a changed app could still make a trip of hundreds of megabytes, which may be too large to open. In the app that takes far more effort, because a trip has at most 500 stops at a time.

Apps from before the limit do not stop at 20,000. They can use up the room that is meant for what was made offline.

More than 5,000 operations made offline can still be rejected, even though the board allowed them. The server may also take the first part of a change that consists of two operations, such as a new stop but not its name.

When a trip becomes full while someone is typing, the form closes and the text is lost.
