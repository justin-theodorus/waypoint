# Measurements

Waypoint is an app in which a group plans a trip together. Everyone has a complete copy of the trip and can change it at any time, also without a connection, and servers pass the changes on. This page says how fast that is, how many people the servers can take, and whether anything gets lost, with the hardware, the settings and the commands to repeat it. All of it is from 2 January 2027 and commit [`7f9edc6`](https://github.com/justin-theodorus/waypoint/commit/7f9edc6). Every run is listed, and not only the best one.

| Question | Target | Measured |
| --- | --- | --- |
| [How long until everyone on a trip has an edit?](#how-long-an-edit-takes-to-reach-everyone) | Under 200 ms for 99 of 100 edits, with 20 editors | **Met.** 6.1 to 6.2 ms in five runs |
| [How many editors can one trip take?](#how-many-editors-one-trip-takes) | None, the limit was to be found | 170 to 180 editors who each make a change every second |
| [How many trips can the servers take?](#how-many-trips-the-servers-take) | None, the limit was to be found | 240 to 260 trips of five such editors, all at once |
| [How long do 1,000 offline operations take to merge into a trip of 10,000?](#how-long-a-large-offline-session-takes-to-merge) | Under 1 second on an iPhone | **Met.** 32 and 35 ms on an iPhone 15 Pro Max |
| [Does an acknowledged operation survive when servers are killed?](#what-survives-when-things-break) | All of them | **Met.** 40 servers were killed, and none of 480,167 operations was missing |
| [Do all replicas end up with the same trip?](#whether-replicas-converge) | Every random run | TODO-CONVERGENCE |
| [How much does a trip store?](#how-much-a-trip-stores) | None, to be reported | 397 bytes for each operation. A snapshot is 71 to 77% of the size of the operations |

Three words come up everywhere. An **operation** is the record of one change, a **replica** is one copy of a trip, and a **sync server** is a program that stores operations and passes them on. [CONTEXT.md](../CONTEXT.md) defines them and the others.

Times are given as **p50, p95 and p99**. p99 is the time within which 99 of 100 edits arrived, so only the slowest 1 in 100 took longer. p50 and p95 are the same for 50 and 95 of 100.

## The machines

Everything except the iPhone ran [on AWS](aws.md), in one zone of Singapore:

| | Server machine | Load generator |
| --- | --- | --- |
| Type | c8g.2xlarge | c8g.xlarge |
| Processors | 8, AWS Graviton4 | 4, AWS Graviton4 |
| Memory | 16 GiB | 8 GiB |
| System | Amazon Linux 2023, Linux 6.18.65, Docker 25.0.14 | The same |
| What runs there | Two sync servers, Postgres 18.7, Redis 8.12.2 and Caddy 2.11.9, and Prometheus, Tempo and Grafana, which watch them | The load test or the chaos tests |

## How long an edit takes to reach everyone

When someone changes a trip, everyone else who has it open should see that at once. Here 20 people have one trip open, and the time runs from when one of them makes a change until the **last** of the other 19 has it. The people are programs that connect like the app does. Each makes one change per second for two minutes, which is more than real people do:

| Run | p50 | p95 | p99 | p99 to each member | Did not arrive |
| --- | --- | --- | --- | --- | --- |
| 1 | 4.9 ms | 5.7 ms | **6.1 ms** | 5.8 ms | 0 of 2,400 |
| 2 | 4.8 ms | 5.7 ms | **6.2 ms** | 5.8 ms | 0 of 2,400 |
| 3 | 4.9 ms | 5.7 ms | **6.2 ms** | 5.8 ms | 0 of 2,400 |
| 4 | 4.9 ms | 5.8 ms | **6.2 ms** | 5.9 ms | 0 of 2,400 |
| 5 | 4.9 ms | 5.7 ms | **6.1 ms** | 5.8 ms | 0 of 2,400 |

The target of 200 ms at p99 is **met**. Neither machine had much to do: the server machine used 0.3 of its 8 processors, and the load generator less than 0.1 of its 4.

This is the time in the servers and in the network between two machines in one zone. Three things are not in it:

- **The way to the servers.** The editors connect to Caddy directly, past CloudFront and the internet. For real people, that way usually takes longer than everything here.
- **The browser.** The programs do not merge what the others send. [Merging](#how-long-a-large-offline-session-takes-to-merge) is measured below.
- **Presence.** They do not say where they are or where their pointer is, which real boards do. So what that costs the servers is in none of the numbers on this page.

<details>
<summary>Where the time goes, for one edit</summary>

![Steps of one edit as bars on a time line of 3.1 ms. Accept operations takes 2.29 ms in all. In it, check takes 0.08 ms and persist 1.88 ms. Then the edit is sent to one connection in 0.21 ms and to the other server in 0.46 ms. That server takes it in 0.05 ms and sends it to its two connections in 0.17 and 0.22 ms.](images/trace.png)

This is one trace in Grafana, from a run of its own with four editors, every edit traced and otherwise the usual settings. Most of the time is `persist`, which is checking the author's role and storing the operation in Postgres. Only then does anyone else get it. `take from another server` and what is below it happened on the other sync server. The acknowledgement to the author, 0.34 ms, is just below the picture. [operating.md](operating.md#watch-the-servers) explains the steps.

</details>

## How many editors one trip takes

The more people edit the same trip at once, the more work it is to pass every change on to all of them. This test adds editors to one trip, who again make one change per second each, until the changes take too long: until p99 passes 200 ms. Each size runs for 10 seconds. A size over the target is tried again, and two of up to three tries decide. These are the p99 of every try, in milliseconds:

| Editors | Search 1 | Search 2 | Search 3 |
| --- | --- | --- | --- |
| 20 | 6 | 6 | 6 |
| 40 | 8 | 8 | 8 |
| 80 | 13 | 13 | 13 |
| 160 | 74 | 73 | 52 |
| 170 | not tried | not tried | 245, 62, 188 |
| 180 | 184 | 137 | 300, 368 |
| 190 | 295, 164, 309 | 392, 295 | not tried |
| 200 | 311, 2,348 | 1,510, 588 | 1,387, 1,423 |
| 240 | 6,075, 9,730 | 8,060, 7,793 | 7,137, 10,560 |
| 320 | never, never | never, never | never, never |
| **Limit** | **180** | **180** | **170** |

`never` means that more than 1 of 100 edits had not arrived everywhere 15 seconds after the run.

**The sync servers were the limit.** Each one does its work in a single Python process, which can use one processor and no more. At the sizes that decide the limit, 170 to 190 editors, both needed that whole processor, or up to 1.4 with the process that builds snapshots. Everything else had room: Postgres used 0.2 to 0.4 processors, the server machine about 3 of its 8, and the load generator about 1 of its 4, with none of its processes above a third of one. So these are limits of the servers and not of the test.

Everyone gets everyone's edits, so the work grows with the square of the number of editors: 180 editors mean over 32,000 deliveries per second. Past the limit, edits come in faster than they can go out, and the wait grows for as long as that lasts. That is why the numbers jump instead of growing slowly.

Far past the limit, **Postgres** gets busy too. With 240 and 320 editors it used 1.5 to 4.0 processors in six of the twelve tries, and the server machine 4.2 to 6.7. The code explains it. Every 5 seconds, each server tells everyone on the trip which operations are stored, and whoever lacks some asks for them ([ADR 0017](adr/0017-the-server-says-what-is-stored-and-replicas-ask.md)). Once the servers are behind, hundreds of editors lack the same operations, and Postgres reads them again for each. The servers counted more than 500,000 operations in one minute that were read like this, and almost none at the sizes up to 160. We did not measure the queries themselves. This comes after the limit and does not set it, because the sync servers needed their whole processors before Postgres did much.

![Two charts of the same five minutes. The upper one shows the propagation latency that the servers measured. It is close to zero until 04:19, jumps to about 5 seconds at p99 and comes back down. The lower one shows the connections on both servers, in equal halves. They grow from 20 to 160, jump to 320 at the same moment as the latency, and then go to 240, 200, 180 and 190.](images/load-test.png)

The dashboard during search 1, with the latency that the servers measured above and the connections of both servers below. `redis` and `same_server` say whether an edit went through both servers or only one. Two things make the upper chart differ from the table:

- It shows less than the table for the same tries, for example about 4 seconds with 240 editors instead of 6 to 10. The servers measure only their own part, from when they have read an edit until they have sent it on. The table also has the time that an edit waited before a busy server read it.
- The flat line near 5 seconds is not a measured 5. The servers only count how many edits took between 2.5 and 5 seconds, or between 5 and 10, and the dashboard estimates a value in between.

At 320 editors, the servers were so busy that they also failed their health check, and the proxy then sent nobody new to them. In the second try with 320 editors of searches 2 and 3, all of them were on one server because of this. The smaller sizes had their editors spread over both servers.

## How many trips the servers take

Usually many small groups plan at the same time, and not one large one. So this test adds more and more trips with five editors each, again with one change per second from everyone, until p99 passes 200 ms. These are the p99 of every try, in milliseconds:

| Trips | Search 1 | Search 2 | Search 3 |
| --- | --- | --- | --- |
| 10 | 5 | 5 | 5 |
| 20 | 5 | 5 | 5 |
| 40 | 6 | 6 | 6 |
| 80 | 7 | 7 | 7 |
| 160 | 17 | 16 | 17 |
| 240 | 96 | 56 | 54 |
| 260 | 213, 88, 142 | 180 | 228, 73, 1,417 |
| 280 | 1,826, 1,878 | 1,754, 1,901 | 1,870, 1,032 |
| 320 | 3,194, 3,712 | 3,638, 3,428 | 3,455, 3,830 |
| **Limit** | **260** | **260** | **240** |

240 trips are 1,200 people who make 1,200 changes per second together. Again **the sync servers were the limit**, with one processor each. Postgres used 0.8 of one. The server machine used about 3 of its 8 processors, and the load generator 0.4 of its 4. Whether more sync servers on the same machine could take more trips was not measured.

### Repeat it

The load test ran on the load generator, in three processes, with nothing else on either machine. Two settings of the servers were not the usual ones. `WAYPOINT_CONNECTIONS_PER_SECOND=1000` lets everyone connect at once, and `WAYPOINT_TRACE_RATIO=0` keeps the servers from tracing each edit.

```sh
deploy/aws/stack.sh load up 5h
deploy/aws/stack.sh settings WAYPOINT_CONNECTIONS_PER_SECOND=1000 WAYPOINT_TRACE_RATIO=0
deploy/aws/stack.sh load-test --only headline --processes 3   # five times
deploy/aws/stack.sh load-test --only editors --processes 3    # three times
deploy/aws/stack.sh load-test --only trips --processes 3      # three times
deploy/aws/stack.sh load-test --only storage
deploy/aws/stack.sh settings
```

[ADR 0028](adr/0028-the-load-test-measures-from-a-fixed-schedule.md) says how the test measures. Its report does not know what the server machine is doing. The processors in use here were read once a second on both machines while it ran, from the counters behind `docker stats` and `top`, and averaged over the busiest 10 seconds of each size. For 20 editors it is the busiest 100 seconds.

## How much a trip stores

The servers keep every change that was ever made to a trip. So that a browser does not need to load all of them, they also build a **snapshot**, which leaves out what no longer matters. This compares the two, on one trip that four simulated people plan, with a mix of changes that should be like a real one: 43% change a detail, 24% move a stop, 12% vote, 11% add a stop, 5% delete one and 5% are about expenses. This was measured once, with `load-test --only storage` above. Here the speed of the machine makes no difference.

| Operations | Their size | For each | Snapshot | Share | Operations on disk | Snapshot on disk |
| --- | --- | --- | --- | --- | --- | --- |
| 500 | 190 KB | 381 bytes | 143 KB | 75% | 294 KB | 13 KB |
| 1,000 | 388 KB | 388 bytes | 300 KB | 77% | 597 KB | 27 KB |
| 2,000 | 789 KB | 394 bytes | 608 KB | 77% | 1.21 MB | 55 KB |
| 5,000 | 1.98 MB | 395 bytes | 1.50 MB | 76% | 3.02 MB | 135 KB |
| 10,000 | 3.97 MB | 397 bytes | 2.82 MB | 71% | 6.06 MB | 259 KB |

Sizes are JSON text, as a replica gets it. A snapshot saves only about a quarter of that, because it holds every operation that still matters, and that includes all moves ([ADR 0010](adr/0010-snapshots-hold-the-operations-that-still-matter.md)). On disk, Postgres compresses a snapshot to about a tenth. It stores each operation in a row of its own, which takes more room than the text. Indexes come on top and are not in the table.

## What survives when things break

Once a server has told someone that a change is stored, the change must never get lost, whatever fails after that. So the chaos tests kill servers and databases and cut connections, while 20 simulated people edit a trip on 3 sync servers with 2 changes per second each. Some of them lose their network meanwhile, go on editing and come back. Afterwards, every operation that a server had acknowledged must be in Postgres, and every replica must show the same trip, also a new one.

Each fault lasted at least 30 seconds, and each scenario ran 20 times, each time on a new trip. Every run passed:

| What was broken, on Docker Compose | Runs passed | Operations made and acknowledged | Of them made offline | Connections lost |
| --- | --- | --- | --- | --- |
| The server with the most people was killed | 20 of 20 | 29,090 | 5,926 | 126 |
| Postgres was killed | 20 of 20 | 36,952 | 7,727 | 280 |
| Redis was killed | 20 of 20 | 28,324 | 5,863 | 0 |
| Every connection was slow | 20 of 20 | 28,539 | 5,766 | 0 |
| Messages got lost, on four routes in turn | 20 of 20 | 112,961 | 24,265 | 780 |
| Connections were cut again and again, on three routes in turn | 20 of 20 | 118,631 | 25,434 | 2,549 |
| **Together** | **120 of 120** | **354,497** | **74,981** | **3,735** |

The same with the servers on Kubernetes, in a kind cluster on the same machine. There, 3 servers were also stopped and replaced one after another, as when a new version comes out:

| What was broken, on Kubernetes | Runs passed | Operations made and acknowledged | Of them made offline | Connections lost |
| --- | --- | --- | --- | --- |
| The server with the most people was killed | 20 of 20 | 30,093 | 6,342 | 132 |
| Postgres was killed | 20 of 20 | 28,268 | 5,902 | 271 |
| Redis was killed | 20 of 20 | 28,082 | 5,797 | 0 |
| Every server was stopped and replaced in turn | 20 of 20 | 39,227 | 8,347 | 281 |
| **Together** | **80 of 80** | **125,670** | **26,388** | **684** |

In all, **40 servers were killed**, 20 in each table, and Postgres and Redis 40 times each.

[operating.md](operating.md#break-the-servers) says what each scenario does and checks. The target is **met**: none of the 480,167 acknowledged operations was missing. These tests show what survives, and not how fast it is. Everything ran on the load generator, in stacks of their own, and the hosted servers were not touched. At the same time the convergence runs below were going on, but on the other machine.

```sh
cd /opt/waypoint   # in deploy/aws/stack.sh shell load
uv run python -m server.chaos --rounds 20 --fault-seconds 30 --members 20 --servers 3
uv run python -m server.chaos --kubernetes --rounds 20 --fault-seconds 30 --members 20 --servers 3
```

## Whether replicas converge

Every copy of a trip must show the same plan in the end, whoever changed what and in whatever order the changes arrived. One test run makes random changes on three replicas and delivers them in random orders, some of them twice and some clocks wrong. Then it checks that all replicas show the same trip. This was repeated as often as the machine could in about 7 hours:

TODO-CONVERGENCE

The runs differ because each one is random. In the second row, some of the replicas run in Python and some in TypeScript, which is what browsers use, and they exchange operations and snapshots. A run that did not converge would have ended the command and shown how to repeat it. No number of random runs proves that there is no mistake left, but it makes a common one very unlikely.

Both ran at the same time on the server machine, which did nothing else meanwhile but keep the hosted version up, with Python 3.13.14, Hypothesis 6.179.0 and Node.js 24.24.0:

```sh
uv run python core/python/tests/converge.py 4000000 --jobs 6
uv run python core/python/tests/converge.py 1000000 --jobs 2 --both-languages
```

The commit that was measured did not have `--both-languages` yet. There, a line of Python around `converge.py` chose the same test, and everything else was the same.

## How long a large offline session takes to merge

Someone plans for hours without a connection, for example on a flight. When they are back, everyone else's phone has to take in all of it at once. Here someone has a trip of 10,000 operations open and receives 1,000 more that another person made offline. The time runs from the message with them until the merged trip can be shown and is saved in the browser. It was measured on an **iPhone 15 Pro Max with iOS 27.2.1**, at `/benchmark.html` of the hosted address, with the default settings. The benchmark was started twice and does five runs each time:

| | One time | The other time |
| --- | --- | --- |
| **Median** | **32 ms** | **35 ms** |
| Each run | 33, 32, 34, 31, 32 ms | 33, 33, 35, 36, 37 ms |
| Read and check the message | 1 ms | 1 ms |
| Merge it into the trip | 1 ms | 0 ms |
| Read the merged trip | 1 ms | 1 ms |
| Finish saving it in the browser | 30 ms | 33 ms |
| Afterwards, compact the saved copy | 46 ms | 47 ms |

The steps are medians. The last one comes after the merge and is not part of it. Which of the two came first was not noted. The target of 1 second is **met**.

Nearly all of the time is saving. The steps before it are close to what Safari can measure at all, because its clock has steps of 1 ms. We checked that they are real: each run compares the merged trip with the one it must be, both in memory and read again from the browser's database. As a check, the same three steps in Node.js on an Apple M4, where the clock is finer, took about 1.2, 0.6 and 0.9 ms.

What to know about this number:

- It is for the replica that **receives** the operations, not for the one that was offline.
- The network and drawing the board are not in it.
- The page makes the trip itself just before, so the browser has already warmed up the code that merges. Right after opening the app, it may be slower.
- We asked for other apps closed and Low Power Mode off, but did not check it. The battery was at 73%.

[development.md](development.md#measure-how-long-a-large-offline-session-takes-to-merge) says how to run it.

## How long a large trip takes to open

A browser has to read the whole trip before it can show it, so a trip with a long history takes longer to open. The servers therefore take at most 25,000 operations for each trip, and [ADR 0034](adr/0034-a-trip-has-a-largest-number-of-operations.md) gives the reasons. This is Chromium 161 without a window, on the server machine, with nothing else to do. The server was on the same machine, so there is no network in it. Medians of nine runs, with the fastest and the slowest:

| Trip | Opened for the first time | Opened from the copy in the browser | List of trips |
| --- | --- | --- | --- |
| 10,000 operations on 300 stops | 0.48 s (0.46 to 0.70) | 0.39 s (0.37 to 0.49) | 0.09 s (0.09 to 0.12) |
| 25,000 operations on 300 stops | 0.46 s (0.42 to 0.99) | 0.26 s (0.22 to 0.33) | 0.25 s (0.24 to 0.30) |
| 25,000 operations that only add stops | 1.8 s (1.7 to 3.7) | 1.6 s (1.4 to 3.6) | 0.63 s (0.62 to 0.69) |

Two of the times do not spread around their median but fall into two groups. Opening the second trip for the first time takes either about 0.45 or about 1.0 seconds, and opening the third one from the copy about 1.6 or about 3.7. We did not look for the reason. An earlier pass with three runs had medians of 1.0 and 3.6 seconds there, and a later one with nine runs 0.46 and 1.6 seconds. So take the slower group as what can happen. No phone was measured.

```sh
WAYPOINT_RUNS=9 scripts/with-services.sh pnpm --filter @waypoint/board measure:open
```

It ran in the container `mcr.microsoft.com/playwright:v1.66.1-noble`, because Playwright has no browsers for Amazon Linux.

## What it cost

Both machines ran only for this, at the [prices in aws.md](aws.md#what-it-costs). The load generator was up for 4.3 hours, which is 0.83 dollars.

TODO-COST
