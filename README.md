# Waypoint

Waypoint is a shared trip board for a group of friends, and it keeps working without a connection.

Trips planned in a group chat go wrong in familiar ways. Ideas get buried, nobody knows which version of the plan is current, and abroad, without a network, the plan is out of reach or people overwrite each other. In Waypoint everyone has the whole trip on their own phone or laptop and can change it at any time. When they are connected again, the changes of everyone merge. Nobody is ever asked to resolve a conflict.

![The plan of a trip to Lisbon with Ideas and four days next to each other. The pointers of two other people, grace and mary, are on two of the stops.](docs/images/plan.png)

| Map | Expenses | On a phone |
| --- | --- | --- |
| ![The stops of the trip as pins on a map of Lisbon, with a list of them next to it](docs/images/map.jpg) | ![Expenses in euros and pounds, the balance of each traveller, and who should pay whom](docs/images/expenses.png) | ![The first day of the trip on the screen of a phone](docs/images/phone.png) |

The people and the trip in these pictures are samples, and you can [try them yourself](#try-it).

## What it does

- **Plan together.** Collect stops in Ideas, vote on them, and drag them onto days, with a mouse, a finger or the keyboard. Changes show on everyone's board at once, and so does who is there and where they point.
- **Work offline.** Install Waypoint like an app. It opens with your trips when there is no connection, takes every kind of change to them, and sends the changes when the connection is back.
- **Get things back.** The history shows who changed what and when. Editors can restore an earlier value and whatever was deleted.
- **Split what you spend.** Every traveller has a balance for each currency, also children and others who never sign in, and the board suggests who should pay whom.
- **See it on a map.** Stops with a location are pins, and a new pin becomes a stop.
- **Decide who takes part.** Invite people with a link as editors or viewers, and remove them again. Signing in takes a code sent by email and no password.

Underneath is a CRDT made for this, a way to store changes so that every copy ends up the same, whatever order they arrive in. There is a reference in Python, a port in TypeScript, and several sync servers, none of which ever picks the winner of a conflict.

**[How Waypoint works](docs/design.md)** explains how an edit travels, how merging works and which trade-offs were made.

## Try it

You need only [Docker](https://docs.docker.com/get-docker/), version 25 or later with Compose, and Git:

```sh
git clone https://github.com/justin-theodorus/waypoint.git && cd waypoint
docker compose --file compose.try.yaml up --build --detach --wait
```

This builds the board and the servers and starts all of Waypoint: two sync servers behind one address, Postgres, Redis, and dashboards that watch them. The first time it also downloads what it needs, which takes a few minutes. Then open `http://127.0.0.1:8080`.

There is a sample trip with four people:

| Sign in as | Role |
| --- | --- |
| `ada@example.com` | Owner, who can also invite people and delete the trip |
| `grace@example.com` | Editor |
| `mary@example.com` | Editor |
| `vera@example.com` | Viewer, who can follow the trip but not change it |

No email is sent. The codes appear in the log of the servers instead. Leave this running in a second terminal, and each code shows up as soon as you ask for it:

```sh
docker compose --file compose.try.yaml logs --follow server | grep "Sign-in code"
```

In PowerShell, end it with `| Select-String "Sign-in code"`. Any other email works too and makes a new user without trips.

**Be several people.** A browser has one person signed in. Use another browser, another profile or a private window for the next one, and put the windows side by side.

**Lose the connection.** Your own network does not matter here, because everything runs on your machine. Take the address away instead, change the trip in several browsers, reload a page if you like, and bring the address back:

```sh
docker compose --file compose.try.yaml stop proxy
docker compose --file compose.try.yaml start proxy
```

**Look at the servers.** The dashboards are at `http://127.0.0.1:3000`. [Running the servers](docs/operating.md#watch-the-servers) explains them.

**Stop and start again.** What you did is kept, and the sample trip is made only once. The last command removes everything, and the next start begins with a new sample trip:

```sh
docker compose --file compose.try.yaml down
docker compose --file compose.try.yaml down --volumes
```

If a port is taken, put `WAYPOINT_PORT=8081` or `WAYPOINT_GRAFANA_PORT=3001` in front of the first command. To leave out the dashboards and use less memory, add `proxy` to the end of it.

**On a phone.** Browsers keep an app for offline use only on `localhost`, `127.0.0.1` and over HTTPS. A phone therefore needs an HTTPS address that leads to Waypoint, and the command above gives you none: it can be reached only from your own machine. Do not make it public as it is, because its passwords are in this repo and the sign-in codes in its log.

## What is not promised

- **Offline changes are safe only in the installed app.** In a browser tab they usually survive too, but the browser may delete them. Safari does so after seven days of use in which you do not open Waypoint. The board warns you while there is something to lose.
- **Not yet confirmed: an iPhone that is offline for more than a week.** Whether the installed app still has its pending changes after eight days is being tested in [#21](https://github.com/justin-theodorus/waypoint/issues/21), until 9 January 2027 at the earliest.
- **Changes that were never sent exist only on your device.** If you lose the device, they are gone. The promise that nothing is lost begins when a server has acknowledged a change.
- **If two people change the same field, the later change shows.** Both are in the history, but they are not blended, also not in notes.
- **If you lose the right to change a trip while you are offline, your changes are not accepted.** The board lists them and lets you save them as a file.
- **Removing someone cannot erase what they have seen.** Their browser deletes its copy when it next connects.
- **No end-to-end encryption.** Whoever runs the servers can read the trips.
- **No map without a connection.** The pins stay, and the base map under them is missing. It comes from [OpenFreeMap](https://openfreemap.org), which learns roughly what area you look at.
- **No bookings, no search for places and no currency conversion.**

## Status and results

Everything described above works and is tested. Two things are not there yet: a hosted version ([#36](https://github.com/justin-theodorus/waypoint/issues/36)), which will run only for a short time, and the final measurements ([#37](https://github.com/justin-theodorus/waypoint/issues/37)). Until then, **every number here is provisional**.

| Question | Target | So far |
| --- | --- | --- |
| Do all replicas end up with the same trip? | Every random run | Provisional: 5,000 of 5,000 random runs, [during development](https://github.com/justin-theodorus/waypoint/pull/58). The machine makes no difference to this. Every pull request does 200 more. A large run is not done yet |
| How long until everyone on a trip has an edit? | Under 200 ms for 99 of 100 edits, with 20 editors | Not measured yet |
| How many editors and trips can the servers take? | None, the limit is to be found | Not measured yet |
| How long do 1,000 offline operations take to merge into a trip of 10,000? | Under 1 second on an iPhone | Not measured on an iPhone yet. Provisional: medians of 11 to 20 ms in Chromium 161 and 21 to 27 ms in WebKit 27.2, on a MacBook with an Apple M4 that was [busy with other work](https://github.com/justin-theodorus/waypoint/pull/71) |
| Does an acknowledged operation survive when servers are killed? | All of them | Every pull request kills servers, Postgres and Redis and compares every operation. A long run is not done yet |
| How much does a trip store? | None, to be reported | Not measured yet |

You can repeat each of these: [convergence](docs/development.md#run-the-checks), [merging](docs/development.md#measure-how-long-a-large-offline-session-takes-to-merge), [propagation, limits and storage](docs/operating.md#measure-how-much-the-servers-can-take), and [failures](docs/operating.md#break-the-servers).

## Read more

| Document | What is in it |
| --- | --- |
| [docs/design.md](docs/design.md) | How Waypoint works and why it is built this way |
| [docs/adr](docs/adr) | Each technical decision with its reasons |
| [CONTEXT.md](CONTEXT.md) | The words used here, such as replica, pending and acknowledged |
| [docs/development.md](docs/development.md) | Work on Waypoint: layout, install, run the checks and the parts one by one |
| [docs/operating.md](docs/operating.md) | Run several servers, on Kubernetes too, watch, measure and break them, and every setting |

To work on the code, you need [uv](https://docs.astral.sh/uv/), [Node.js](https://nodejs.org), [pnpm](https://pnpm.io) and Docker. Then `scripts/setup.sh` installs the rest, and `scripts/check.sh` runs everything that a pull request must pass.
