# How Waypoint works

Waypoint lets a group plan a trip at the same time, with or without a connection, and never asks anyone to resolve a conflict. This document explains how: the way of an edit from one screen to all others, how changes merge, and what was given up for it. You need no background in distributed systems. [CONTEXT.md](../CONTEXT.md) defines the words, and each section links to the decision records (ADRs) that hold the details.

## The idea

Most shared apps keep the one true copy on a server, and a phone without a network is locked out of it. In Waypoint, every browser keeps a complete copy of the trip. Such a copy is called a **replica**.

People change their own replica directly. What travels between replicas is not the trip but **operations**, each a small record of one change: "user A set the time of this stop to 10:00". The rules for combining operations are built so that two replicas with the same operations always show the same trip, in whatever order they got them and however often. A data structure with this property is called a CRDT, a conflict-free replicated data type.

So nobody has to be online to edit, and no server has to decide who was right.

## The parts

```mermaid
flowchart LR
  subgraph browser [Browser of one person]
    board[Trip board] <--> core[CRDT core, TypeScript]
    board <--> store[(IndexedDB)]
  end
  subgraph servers [Any number of sync servers]
    one[Sync server]
    two[Sync server]
  end
  board <-- WebSocket --> one
  one --> postgres[(Postgres)]
  two --> postgres
  one <-- Redis --> two
  two <-- WebSocket --> others[Browsers of the others]
```

| Part | What it does |
| --- | --- |
| **CRDT core** | Turns changes into operations and operations into a trip. It has no network, no storage and no clock of its own. There are two, a reference in Python and a port in TypeScript, which must pass the same test vectors |
| **Trip board** | What people see, a web app that can be installed. It keeps everything in the browser's database, IndexedDB |
| **Sync server** | Checks who may do what, stores operations and passes them on. It reads trips with the Python core to build snapshots, but it never picks the winner of a conflict ([ADR 0006](adr/0006-server-reads-trips-and-keeps-every-operation.md)) |
| **Postgres** | Keeps every operation forever, and users, roles and invites |
| **Redis** | Carries operations and presence between servers quickly, and counts requests that are limited, such as attempts to sign in. It may lose messages, and no operation depends on it ([ADR 0007](adr/0007-any-server-serves-any-trip.md)) |

## How an edit travels

Ada changes the time of a stop. Grace has the same trip open, connected to another server.

```mermaid
sequenceDiagram
  participant A as Ada's browser
  participant S1 as Server 1
  participant P as Postgres
  participant S2 as Server 2
  participant G as Grace's browser
  A->>A: save the operation, then show it
  A->>S1: operation
  S1->>S1: check it
  S1->>P: store it
  S1-->>A: acknowledged
  S1->>S2: through Redis
  S2->>G: operation
  G->>G: merge, save and show it
```

1. **Ada's browser saves the operation and then shows the change.** Saving comes first, so that nothing that was on the screen can disappear after a crash ([ADR 0013](adr/0013-the-browser-saves-before-it-shows-or-sends.md)). Without a connection, it ends here for now. The operation is **pending**: it exists only on this replica.
2. **The server checks it.** Is it valid, is its author the person who is signed in, and may they change this trip right now? An operation that its author had no right to make is **rejected** ([ADR 0004](adr/0004-check-access-on-arrival.md)), and so is one for a trip that is full ([ADR 0034](adr/0034-a-trip-has-a-largest-number-of-operations.md)). One that is not valid is refused, which happens only if an app is broken.
3. **The server stores it in Postgres and only then acknowledges it.** From here on, an **acknowledged** operation is never lost, even if this server dies in the next moment.
4. **Everyone else gets it.** The server sends it to its own connections on the trip, and through Redis to the other servers, which do the same.
5. **Grace's browser merges it** into her replica and shows the result.

### When something goes wrong

- **Ada was offline.** On connecting, each side says how far it has got with every replica's operations. This list is called a version vector. Ada's browser sends what the server lacks, and the server sends what she lacks. That works because each replica numbers its operations without a gap, so "up to 41" says exactly what is there ([ADR 0002](adr/0002-gapless-sequence-in-operation-ids.md), [ADR 0012](adr/0012-the-server-takes-operations-only-in-order-from-one-user.md)).
- **An acknowledgement got lost.** Ada's browser sends the operation again. The server knows its ID and does not store it twice.
- **Redis lost a message.** Every few seconds, each server reads from Postgres what is stored and tells its replicas if that has changed. Whoever lacks something asks for it ([ADR 0017](adr/0017-the-server-says-what-is-stored-and-replicas-ask.md)).
- **A server died.** Any server serves any trip, so its replicas connect to another one and catch up. They come back at random moments, so that they do not overwhelm it. A connection that is too slow is closed and catches up the same way ([ADR 0026](adr/0026-slow-connections-are-closed-and-reconnects-are-spread.md)).
- **Ada's sign-in expired on the way.** She keeps her trips and can go on changing them. Sending hers and getting those of others waits until she signs in again ([ADR 0020](adr/0020-the-app-opens-from-the-browser.md)). If she signs out, the browser deletes them instead ([ADR 0035](adr/0035-signing-out-leaves-nothing-in-the-browser.md)).
- **Her app is weeks old.** The server accepts operations in every older format. If the trip has something that her app cannot read, the app first sends all of hers and then asks her to update ([ADR 0009](adr/0009-versioned-json-operations.md), [ADR 0024](adr/0024-an-outdated-app-sends-but-does-not-receive.md)).

Two shortcuts keep this quick. A replica that lacks a lot starts from a **snapshot**, a trip saved together with what it covers, and not from every single operation ([ADR 0010](adr/0010-snapshots-hold-the-operations-that-still-matter.md), [ADR 0016](adr/0016-snapshots-are-built-by-another-process.md), [ADR 0025](adr/0025-the-browser-compacts-its-own-copy.md)). And all tabs of a browser share one replica and one connection for each trip ([ADR 0018](adr/0018-one-tab-connects-for-all.md)).

## How merging works

Each kind of change has a rule for when two people change things at the same time, which here also means: before either of them has seen the change of the other.

### One value: the later change wins

The name, time, notes, link and location of a stop are separate fields. If Ada changes the time and Grace the notes, both changes stay. If both change the time, the later change shows, and the other is **superseded** and remains in the history.

"Later" goes by a clock that combines the time of day with a counter, so a change that somebody made after seeing another always counts as later. If two are exactly equal, the replica ID decides, which is arbitrary but the same for everyone. The time of day matters for people who were offline. With a mere counter, a busy group would always win over someone who made the more recent change on a plane ([ADR 0001](adr/0001-hybrid-logical-clock-for-last-writer-wins.md)).

Clocks can be wrong. A replica whose clock is more than a minute ahead has its pending operations corrected before it sends them ([ADR 0023](adr/0023-a-corrected-operation-was-never-sent.md)).

### Order: what was added together stays together

Days, and the stops on each day, have an order that everyone can change. An operation does not say "put it in position 3", because position 3 may be something else on another replica. It says next to which other stop it belongs. Waypoint uses a published method for this, Fugue. If Ada adds three stops in a row and Grace adds two in the same place, the result is Ada's three and then Grace's two, or the other way round, but never a mix ([ADR 0005](adr/0005-fugue-for-ordered-lists.md)).

### Moving: a stop is in one place

Each stop has one value that says where it is: on which day or in Ideas, and next to what. Moving a stop sets this value, and the later move wins. If a move were a deletion and a new stop, two people who move the same stop would end up with two of it.

### Deleting: deleted stays deleted, until somebody restores it

If Grace deletes a stop while Ada changes it, it stays deleted. Otherwise deleted stops would reappear each time someone came back online. Ada's change is kept as well, and if the stop is restored from the history, it comes back with her change ([ADR 0003](adr/0003-delete-wins-with-restore.md), [ADR 0030](adr/0030-the-server-lists-history-and-the-board-explains-it.md)).

Deleting a day does not delete its stops. They appear in Ideas, also one that somebody offline adds to that day later.

### Votes and money

A vote is one value for each member and stop, so voting on the phone and on the laptop counts once. The totals are counted from the votes each time and never stored.

An expense is corrected as a whole. Each correction is a complete **revision** of it, and the latest counts. If the amount and the split merged separately, the amount of one person could meet the split of another and no longer add up. Balances are worked out from the expenses on each replica, with a fixed rule for who carries the leftover cent, so everyone sees the same ([ADR 0011](adr/0011-expenses-are-whole-revisions.md)).

### An example

While Ada is on a flight, she moves "Oceanarium" from Ideas to day 1, changes the time of the castle to 11:00 and deletes the tram ride. Meanwhile, Grace moves "Oceanarium" to day 3 after Ada did, adds a note to the castle, and votes for the tram ride. When Ada lands, all of them see this:

- "Oceanarium" is on day 3 and only there, because Grace's move is the later one.
- The castle has Ada's time and Grace's note.
- The tram ride is gone. If somebody restores it, it still has Grace's vote.

## What is not merged

Some things need one answer at once, and a merge could not give it:

- **Who may do what.** Members, roles and invites are ordinary rows in Postgres and can change only online. If roles merged like everything else, a person who was removed could bring themselves back with an offline edit ([ADR 0008](adr/0008-roles-live-outside-the-crdt.md), [ADR 0014](adr/0014-changed-access-is-read-again-not-sent.md), [ADR 0015](adr/0015-an-invite-link-is-a-secret-for-many-people.md), [ADR 0021](adr/0021-a-deleted-trip-has-no-members.md)).
- **Who is there.** **Presence**, meaning who is on the trip and where they point, is worth something only at the moment. Only the latest state is passed on, at most ten times a second, and nothing of it is stored ([ADR 0031](adr/0031-presence-is-the-latest-state-not-a-stream.md)).

## Trade-offs

| We chose | It gives | It costs |
| --- | --- | --- |
| A complete copy on every replica | Everything works offline and at once | Whoever can open the browser profile can read the trips in it until their user signs out, also after the session has expired. What was never sent exists only there ([ADR 0013](adr/0013-the-browser-saves-before-it-shows-or-sends.md), [ADR 0020](adr/0020-the-app-opens-from-the-browser.md)) |
| The later change wins | Nobody has to resolve a conflict | Of two changes to the same field only one shows, also in long notes. The other is in the history ([ADR 0001](adr/0001-hybrid-logical-clock-for-last-writer-wins.md)) |
| Deleting wins over editing | What was deleted stays away | An edit may go to a stop that is gone, until someone restores it ([ADR 0003](adr/0003-delete-wins-with-restore.md)) |
| Access is checked when an operation arrives | Nobody can get around a removal with a wrong clock | Honest offline work is rejected too, if the right to it ended before it arrived. Its author can save it as a file ([ADR 0004](adr/0004-check-access-on-arrival.md)) |
| Every operation is kept forever | Earlier values and deleted stops can be restored, and no abandoned phone blocks anything | Storage for a trip only grows, so a trip can become full. Then nobody can change it or make room, not even by deleting things ([ADR 0006](adr/0006-server-reads-trips-and-keeps-every-operation.md), [ADR 0034](adr/0034-a-trip-has-a-largest-number-of-operations.md)) |
| Whoever joins gets the whole trip | Every replica can restore what was deleted, together with the changes made to it since, also offline. That works only if each one has what was deleted | New members can read everything ever written on the trip, also what was deleted before they came. Hiding deleted things from them would leave them with replicas that cannot restore the same as others can, and replaced values are in the history that every member reads ([ADR 0003](adr/0003-delete-wins-with-restore.md), [ADR 0010](adr/0010-snapshots-hold-the-operations-that-still-matter.md), [ADR 0030](adr/0030-the-server-lists-history-and-the-board-explains-it.md)) |
| The server can read trips | Quick joining, from snapshots that the server builds | No end-to-end encryption ([ADR 0006](adr/0006-server-reads-trips-and-keeps-every-operation.md)) |
| Any server serves any trip | A server can die at any time, without a handover | Every server reads the messages of all trips, which limits how far adding servers helps ([ADR 0017](adr/0017-the-server-says-what-is-stored-and-replicas-ask.md)) |
| Operations that come too fast are slowed down, never refused | One busy user does not hold up the others, and nobody loses work | Each server counts for itself, so someone connected to several of them may send more ([ADR 0033](adr/0033-requests-are-refused-and-operations-only-slowed-down.md)) |
| Operations as readable JSON | Both languages can share test vectors that people can read | More bytes than a binary format ([ADR 0009](adr/0009-versioned-json-operations.md)) |
| Our own CRDT, in two languages | It fits trips exactly, such as moves that never duplicate | Each change to it has to be made and tested twice |
| The base map comes from a public service | No key and no map server | It learns roughly where the trip goes, and is missing offline ([ADR 0032](adr/0032-the-pins-work-without-the-base-map.md)) |

## What is promised, and what is not

**Promised:** replicas with the same operations show the same trip, and an acknowledged operation is never lost, also when a server dies.

**Not promised:** offline safety outside the installed app. A browser may delete what a page has saved, and Safari does so after seven days of use without a visit. Whether the installed app on an iPhone keeps pending changes for eight days is still being tested in [#21](https://github.com/justin-theodorus/waypoint/issues/21) and **not yet confirmed**. The [README](../README.md#what-is-not-promised) has the full list.

## How we check it

- **Random tests of merging.** Simulated replicas make random changes and exchange them in random orders, with duplicates. In the end all must show the same trip, also when some run in Python and some in TypeScript.
- **Chaos tests.** Simulated members edit a trip while servers, Postgres and Redis are killed and the network is slow or cut. Then each acknowledged operation is looked up in Postgres ([ADR 0027](adr/0027-chaos-runs-compare-operations-not-counts.md), [ADR 0029](adr/0029-ready-needs-postgres-and-alive-does-not.md)).
- **Browser tests.** Automated browsers use the real board and real servers, with the network switched off and on.
- **Measurements.** Servers measure how long an edit takes through them and trace single ones. A load test measures the whole way ([ADR 0019](adr/0019-propagation-is-measured-by-the-servers.md), [ADR 0022](adr/0022-traces-start-where-a-server-receives.md), [ADR 0028](adr/0028-the-load-test-measures-from-a-fixed-schedule.md)).

On AWS, 99 of 100 edits reached all of 20 editors within about 6 ms, against a target of 200 ms. After 40 servers were killed while people edited, none of 480,167 acknowledged operations was missing. TODO-CONVERGENCE [measurements.md](measurements.md) has all results with the hardware, the settings and the commands.
