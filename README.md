# Waypoint

Waypoint is a shared trip board that a group edits together, online or offline. Everyone's changes merge when they reconnect, with no conflict dialogs. Underneath is a custom CRDT with a Python reference and a TypeScript port.

It is at an early stage: you can sign in, create a trip, invite others with a link as editors or viewers, plan its days and stops together, live, vote on ideas and split what you spend. Every traveller has a balance per currency, and the board suggests who should pay whom. Stops with a location are pins on a map, where editors also add stops. You see who else is on the trip, which day or stop they are on, and their pointers. You can install it on a phone or laptop, and it opens with your trips when there is no connection. The browser saves the trip and your changes, and sends them when the connection is back, also after it was closed in between. Several tabs with the same trip stay in step, also offline, and share one connection. If your sign-in expires meanwhile, you can still read and change your trips, and sign in again to send the changes. If you lose the right to change a trip while you are offline, the board lists what was not accepted and lets you save it as a file. The owner can delete a trip for everyone. The history of a trip shows who changed what and when, and which later change replaced a value. Editors can restore earlier values and whatever was deleted. A trip with a long history opens from a recent snapshot, which the server builds in the background, and the operations after it. The browser also keeps its own copy of a long trip small, without giving up anything that is not sent yet.

[CONTEXT.md](CONTEXT.md) defines the words used here, and [docs/adr](docs/adr) records the technical decisions and their reasons.

## Layout

| Directory | Contents |
| --- | --- |
| `core/python` | CRDT core, the reference (`waypoint_core`) |
| `core/typescript` | CRDT core, the port (`@waypoint/core`). It does not depend on the board |
| `core/vectors` | Test vectors that both cores must pass |
| `server` | Sync server, FastAPI (`waypoint_server`), and in `server/loadtest` its load test |
| `board` | Trip board, React and Vite (`@waypoint/board`) |
| `server/simulation` | Simulated members, on the Python core and the real protocol, and the users and trips of the chaos and load tests |
| `server/chaos` | Chaos tests |
| `deploy` | Container image of the server, the proxy in front of several, and the setup of Prometheus, Tempo, Grafana and Toxiproxy. `deploy/kind` runs the servers on Kubernetes |
| `scripts` | Setup, checks and the load test, the same for people and CI |

## Install

You need [uv](https://docs.astral.sh/uv/), [Node.js](https://nodejs.org) 22.13 or later, [pnpm](https://pnpm.io) and [Docker](https://docs.docker.com/get-docker/) with Compose. uv installs Python itself if it is missing. The setup script also downloads the Chromium build that the browser tests use.

```sh
git clone https://github.com/justin-theodorus/waypoint.git && cd waypoint
scripts/setup.sh
```

## Run the checks

```sh
scripts/check.sh
```

This runs lint, format check, typecheck and tests for both languages, and browser tests against the built board. Everything runs at the same time, except the Python tests marked `containers`. They start and stop containers, which can disturb a browser, so they run after the browser tests. Every pull request must pass it in CI, where two jobs share the checks: `scripts/check.sh browser` runs the browser tests and `scripts/check.sh rest` everything else.

To run one check at a time:

| | Python | TypeScript |
| --- | --- | --- |
| Lint | `uv run ruff check` | `pnpm lint` |
| Format check | `uv run ruff format --check` | `pnpm format:check` |
| Fix formatting | `uv run ruff format` | `pnpm format` |
| Typecheck | `uv run mypy` | `pnpm typecheck` |
| Tests | `scripts/with-services.sh uv run pytest` | `pnpm test` |
| Browser tests | | `scripts/with-services.sh pnpm test:browser` |

The browser tests use Chromium. Those about installing the app, expired sessions and storage also pass in WebKit, the engine of Safari:

```sh
pnpm --filter @waypoint/board exec playwright install webkit
scripts/with-services.sh pnpm test:browser install expired-session storage-warning --browser=webkit
```

The benchmark below passes there too, as `benchmark`.

`scripts/with-services.sh` starts Postgres and Redis from `compose.yaml` for one command, on free ports, and removes them afterwards. The server's tests also build the server's image and start the Compose stack with two servers, Prometheus, Tempo and Grafana, under a project name of its own. The cores' tests need neither: `uv run pytest core/python` and `pnpm --filter @waypoint/core test`.

The convergence tests make random changes on several replicas and deliver them in random orders with duplicates. In one test all replicas are Python, and in the other Python and TypeScript replicas exchange operations and snapshots, which needs Node.js. Each does a quick 200 runs by default, in CI too, or as many as `WAYPOINT_CONVERGENCE_RUNS` says. To do a very large number of runs in Python, on half of the processors, and report how many converged:

```sh
uv run python core/python/tests/converge.py 100000
```

`--jobs` sets how many processes it uses. It stops at the first run that does not converge and exits non-zero.

## Run it locally

```sh
docker compose up --detach --wait
export WAYPOINT_DATABASE_URL=postgresql://waypoint:waypoint@127.0.0.1:5432/waypoint
export WAYPOINT_REDIS_URL=redis://127.0.0.1:6379
export WAYPOINT_LOCAL=1
uv run waypoint-server migrate
uv run waypoint-server serve --reload
```

In another terminal, start the board with `pnpm --filter @waypoint/board dev` and open the address it prints. It expects the server at `http://127.0.0.1:8000`, or at `WAYPOINT_SERVER_URL`.

To sign in, enter an email such as `ada@example.com`. The code appears in the server's log. To skip the code, create test users with `uv run waypoint-server create-user ada@example.com`, which prints the value of their `waypoint_session` cookie.

To edit a trip with someone else, open it, choose Share and create an invite link. Then open the link in another browser and sign in there as someone else. To add a test user without a link, take the trip's ID from the end of its address:

```sh
uv run waypoint-server add-member <trip ID> grace@example.com --role viewer
```

`docker compose down --volumes` removes Postgres and Redis with their data. If port 5432 or 6379 is taken, set `WAYPOINT_POSTGRES_PORT` or `WAYPOINT_REDIS_PORT`.

### Try it without a network

`pnpm --filter @waypoint/board dev` does not work offline, because only the built board has the service worker that keeps the app in the browser. Build and serve it instead:

```sh
pnpm --filter @waypoint/board build
pnpm --filter @waypoint/board preview
```

Open the address it prints and sign in. Once your trips are listed, stop the preview or turn off the network in the browser's developer tools, and reload. Browsers allow installing and opening offline only on `localhost`, `127.0.0.1` and over HTTPS, so a phone needs an HTTPS address.

### Use another base map

The map shows [OpenFreeMap](https://openfreemap.org), which needs no key. To use another one, give the address of its MapLibre style when you build the board or start it with `dev`:

```sh
WAYPOINT_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/positron pnpm --filter @waypoint/board build
```

The style says where its tiles are and whom to credit, and the map shows the credits. Without a connection only the base map is missing, not the pins. [ADR 0032](docs/adr/0032-the-pins-work-without-the-base-map.md) has the reasons.

### Measure how long a large offline session takes to merge

```sh
pnpm --filter @waypoint/board build
pnpm --filter @waypoint/board preview --host
```

Open `/benchmark.html` at the address it prints and choose Start. The page needs neither a server nor a sign-in, and keeps what it saves apart from your trips. To measure a phone, connect it to the same network as the computer and open the address printed under Network, such as `http://192.168.1.20:4173/benchmark.html`. This page works there without HTTPS.

It makes a trip with 10,000 operations. The last 1,000 of them are made while another person makes 1,000 more offline. Then it measures how long these take to merge into a copy of the trip, several times, and shows the median, the spread, each step and the settings. You can change the numbers. The time runs from the message with the operations, as text, until the merged trip can be shown and is saved in IndexedDB. The network and drawing the board are not part of it. The code is in `board/src/benchmark`, and `board/e2e/benchmark.spec.ts` runs it in an automated browser.

Close other apps before you measure, and give the browser and the device with every number.

### Run several servers

```sh
docker compose --profile servers up --build --detach --wait
```

This starts two sync servers behind one address, `http://127.0.0.1:8080`. Any of them serves any trip, and the proxy sends each connection to one of those that are running. `WAYPOINT_SERVERS` sets how many there are, and `WAYPOINT_PORT` the port. To use them, start the board with `WAYPOINT_SERVER_URL=http://127.0.0.1:8080 pnpm --filter @waypoint/board dev`. Sign-in codes are in `docker compose --profile servers logs server`, and `docker compose --profile servers down --volumes` removes everything.

A proxy of your own must pass the `Host` header on, because a server accepts live connections only from pages of the same address.

### Watch the servers

```sh
docker compose --profile servers --profile monitoring up --build --detach --wait
```

This also starts Prometheus, Tempo and Grafana. The dashboards are at `http://127.0.0.1:3000`, or at the port in `WAYPOINT_GRAFANA_PORT`, and need no sign-in, because only this machine can reach them. Give both profiles to `docker compose down --volumes` too.

The first dashboard shows the metrics:

| Metric | Meaning |
| --- | --- |
| `waypoint_propagation_seconds` | How long an edit takes to reach everyone else on the trip, as measured by the servers |
| `waypoint_rooms` | Trips that someone has open on this server. A trip that is open on two servers counts on both |
| `waypoint_connections` | Open WebSockets on this server |
| `waypoint_reconnects_total` | How often a replica came back after it had lost its connection. The dashboard shows it per minute. Opening or reloading a trip does not count, and neither does another tab taking over the connection. A connection that ended because the session expired, and comes back after a new sign-in, does not count either. Nor do the short connections that save or send changes of trips that are not open |
| `waypoint_caught_up_operations_total` | How many operations replicas lacked and got from Postgres instead of live, one by one or in a snapshot. The label `reason` says why: `open` when a trip was opened, `reconnect` after a lost connection, and `comparison` when a replica lacked some of what a server said is stored, mostly because a message between servers got lost |
| `waypoint_operation_log_operations`, `waypoint_operation_log_bytes` | How many operations Postgres has, and the disk space they take with their indexes, for all trips. Every server reports the same |

Propagation latency is measured **from** when a server has read a message with operations from their author's connection **to** when a server has sent them to another connection on the trip, which can also be another tab of the author. Each message counts once for every connection that gets it, however many operations it has. That covers checking the operations, storing them in Postgres, relaying them and waiting behind earlier messages to the same connection. The label `path` says how they got there: `same_server` if both connections are on one server, and `redis` if they are on two. It does not cover:

- the network between browsers and servers, or the time that an operation was pending on its replica
- the time that a message waits because the server is still busy with an earlier one from the same connection
- operations that a member gets from Postgres, when catching up or because a message between servers got lost, for example while Redis is down

[ADR 0019](docs/adr/0019-propagation-is-measured-by-the-servers.md) has the reasons. Metrics contain no emails, names or IDs.

A server serves its metrics only if `WAYPOINT_METRICS_ADDRESS` is set, and then at that address, separately from the API. In Compose this is port 9464 of every server, which is not published and which the proxy does not pass on. Prometheus finds the servers by itself, also when their number changes.

The second dashboard, Traces, lists operations on their way to every member, one trace for each message with operations. Choose one to see how long each step took and on which server:

| Step | Meaning |
| --- | --- |
| `accept operations` | From when a server has read the message from the author's connection until it is done with it. The other steps belong to this one |
| `check` | Whether the operations are valid and by the signed-in user |
| `persist` | Checking the author's role and storing the operations in Postgres, with the wait for a database connection |
| `acknowledge` | Until the acknowledgement is sent to the author |
| `send to a connection` | Until the operations are sent to another connection on the trip. There is one for each connection |
| `send to other servers` | Until Redis has the message for the other servers |
| `take from another server` | Another server with the trip open queues that message for its own connections. Sending is a step of its own again |

Like the propagation latency, a trace leaves out the browsers and the network to them. It does not show members who got the operations from Postgres. `send to other servers` has failed if Redis did not take the message. A missing `take from another server` proves nothing, because usually no other server has the trip open. The metric above counts what members got from Postgres instead. Building a snapshot happens in a process of its own, which is neither measured nor traced. [ADR 0022](docs/adr/0022-traces-start-where-a-server-receives.md) has the reasons.

Traces contain no emails, names, trip contents or queries, and no IDs of users, replicas or trips. A server has a random ID, which it logs when it starts.

`WAYPOINT_TRACE_RATIO=0.1` in front of the command traces a tenth of the messages, and `0` none. Use a low number for load tests, because every connection adds a step to every trace. Neither Tempo nor Prometheus is published or reachable through the proxy.

### Run them on Kubernetes

```sh
deploy/kind/stack.sh up
```

This creates a [kind](https://kind.sigs.k8s.io) cluster of one node, which is one Docker container, and starts Postgres, Redis, two sync servers and the proxy in it. The address is again `http://127.0.0.1:8080`. It needs only Docker, `curl` and `openssl`, on macOS or Linux. `kind` and `kubectl` are downloaded in fixed versions to `.kind` in this checkout, and your own `~/.kube/config` is neither read nor changed. Run `up` again after a change: it builds the image, migrates the database and replaces the servers one after another, while everyone can go on. It refuses a cluster that another checkout has created. Give yours another name in `WAYPOINT_KIND_CLUSTER` then, and another port.

```sh
deploy/kind/stack.sh kubectl get pods                       # any command of kubectl
deploy/kind/stack.sh kubectl logs --selector app=server     # has the sign-in codes
deploy/kind/stack.sh kubectl exec deploy/server -- waypoint-server create-user ada@example.com
deploy/kind/stack.sh down                                   # deletes the cluster with its data
```

`WAYPOINT_SERVERS` in front of `up` sets how many servers there are, and `WAYPOINT_PORT` the port of a new cluster. `up --monitoring` adds Prometheus, Tempo and Grafana. Give the option each time. The dashboards are at `http://127.0.0.1:3000` while this runs:

```sh
deploy/kind/stack.sh kubectl port-forward service/grafana 3000
```

Only the proxy is reachable from outside the cluster. Everyone has the same address there, so all share one limit for sign-in codes. Kubernetes asks each server two questions:

| Address | Meaning |
| --- | --- |
| `/healthz` | Whether the server can serve trips now, which needs Postgres. While it cannot, it gets no new connections |
| `/livez` | Whether it works at all. It fails if the background work of the server has ended, and then the server is started again. An outage of Postgres or Redis does not count |

[ADR 0029](docs/adr/0029-ready-needs-postgres-and-alive-does-not.md) has the reasons.

### Measure how much the servers can take

```sh
scripts/load-test.sh > load-test.md
```

This starts two sync servers with Postgres, Redis and the proxy, puts load on them, writes a report and removes everything again. It takes about 15 minutes. `--short` only shows that everything works, in about a minute, and CI runs that. `--help` lists the other arguments, `--only` picks parts, and `WAYPOINT_SERVERS=4` in front of the command starts four servers.

| Part | What it does |
| --- | --- |
| `headline` | 20 editors on one trip make one operation per second each, for two minutes |
| `editors` | Adds editors to one trip until p99 passes 200 ms, and narrows down where. A load over the target is tried again and counts only if two of up to three tries are over it |
| `trips` | The same with more and more trips of five editors |
| `storage` | Plans one trip with 500 to 10,000 operations and compares its snapshot with the operations |

Latency runs from when an operation was due, by a schedule fixed before the run, until the last of the other members has received it. Both times come from the clock of the load generator. An operation that did not arrive counts as infinitely slow. The report has the machine, the settings, the processors that each container used and how many connections were closed. It also says when the load generator itself was too slow, because then the run says nothing about the servers. [ADR 0028](docs/adr/0028-the-load-test-measures-from-a-fixed-schedule.md) has the reasons.

Everything shares one machine, so close other apps before you measure, and give the machine with every number. On a Mac, Docker Desktop passes on every message between the load generator and the proxy. That takes processor time too, which the report does not show. The command fails if an acknowledged operation is missing from Postgres, if a server refuses one, or if one of the headline run does not reach everyone. Being slow is a result and not a failure.

To measure servers that are already running, give their address and database. The users and trips of the test stay there, so do not use a database that you want to keep:

```sh
WAYPOINT_DATABASE_URL=postgresql://... uv run python -m server.loadtest --url https://... --setting "Servers=what they run on"
```

Set `WAYPOINT_CONNECTIONS_PER_SECOND` high there, because all members connect at once, and `WAYPOINT_TRACE_RATIO` to `0`.

### Break the servers

```sh
uv run python -m server.chaos
```

This starts a stack of its own on free ports, breaks it while simulated members edit a trip, and removes it again, also after a failure or Ctrl+C. Some of the members lose their network meanwhile, go on editing and come back. To run only some of the scenarios, name them:

| Scenario | What is broken |
| --- | --- |
| `kill-server` | The server with the most members is killed and started again |
| `restart-postgres`, `restart-redis` | Postgres or Redis is killed and started again |
| `latency` | Every connection is slow: from members to the servers, and from the servers to Postgres and Redis |
| `drops` | What is sent gets lost while the connection stays open: to members, from members, from Postgres, and between servers |
| `disconnects` | Connections are cut again and again, on each of the same three routes in turn |

[Toxiproxy](https://github.com/Shopify/toxiproxy) does the last three. After each scenario everyone comes back online. Then every acknowledged operation must be in Postgres as it was made, and every replica and a new one must read the trip that the operations in Postgres make. A run also fails if a fault did not strike, for example because nobody lost a connection. Every round has a trip of its own. The command exits non-zero if anything failed.

Each run writes a report to `reports/chaos`, as Markdown and JSON, with what was broken, how many operations were made and the result. The logs of all containers are next to it.

By default each fault lasts 10 seconds and comes in 3 rounds, with 8 members on 2 servers. For a longer run:

```sh
uv run python -m server.chaos --rounds 20 --fault-seconds 30 --members 20 --servers 3
```

`--changes-per-second` is for each member, and `--seed` repeats the random choices of an earlier run, but not its timing. CI runs every scenario once with short faults, in a job of its own.

To kill pods instead, in a kind cluster that the command creates and deletes again:

```sh
uv run python -m server.chaos --kubernetes
```

The scenarios there are `kill-server`, `restart-postgres`, `restart-redis` and `rolling-restart`, in which every server is stopped and replaced in turn. That one also fails if a server did not stop by itself in time. The checks and the report are the same. Kubernetes replaces a killed pod at once, also before the time for the fault is over. CI runs this too. [ADR 0027](docs/adr/0027-chaos-runs-compare-operations-not-counts.md) and [ADR 0029](docs/adr/0029-ready-needs-postgres-and-alive-does-not.md) have the reasons.

### Server settings

| Variable | Meaning |
| --- | --- |
| `WAYPOINT_DATABASE_URL` | Postgres. Required |
| `WAYPOINT_REDIS_URL` | Redis. Required |
| `WAYPOINT_SMTP_URL` | Mail server for sign-in codes, `smtps://user:password@host:465`, with special characters percent-encoded. Required unless `WAYPOINT_LOCAL` is `1` |
| `WAYPOINT_EMAIL_FROM` | Sender of those emails. Required with `WAYPOINT_SMTP_URL` |
| `WAYPOINT_CODE_LIFETIME_SECONDS` | How long a sign-in code works. 10 minutes by default |
| `WAYPOINT_SESSION_LIFETIME_SECONDS` | How long a person stays signed in. 90 days by default |
| `WAYPOINT_COMPARE_INTERVAL_SECONDS` | How often a server looks in Postgres for operations and changed roles that it was not told about. 5 seconds by default |
| `WAYPOINT_PRESENCE_CHECK_SECONDS` | How often a server asks everyone on a trip whether they are still there. Whoever does not answer three times disappears from the list. 5 seconds by default |
| `WAYPOINT_METRICS_ADDRESS` | Where to serve metrics for Prometheus, such as `127.0.0.1:9464`. There is no sign-in, so it must be reachable only from a private network. Not served by default |
| `WAYPOINT_TRACES_URL` | Where to send traces, over OTLP and HTTP, such as `http://127.0.0.1:4318/v1/traces`. Nothing is traced by default |
| `WAYPOINT_TRACE_RATIO` | The share of messages with operations to trace, from `0` to `1`. The server that receives a message decides for the others too. `1` by default |
| `WAYPOINT_CONNECTIONS_PER_SECOND` | How many new connections a server takes on per second. It turns the rest away, and they try again later. 100 by default |
| `WAYPOINT_PING_SECONDS` | How often a server checks that a replica is still there. It lets go of one that does not answer and takes nothing for as long. 20 seconds by default |
| `WAYPOINT_LOCAL` | `1` prints sign-in codes to the log when no mail server is set, and lets the session cookie travel over plain HTTP. Never set it on a public server |
| `FORWARDED_ALLOW_IPS` | Uvicorn's list of proxies to trust. Behind a proxy it must name that proxy, or everyone shares one rate limit. Never use `*`, which lets clients invent addresses |
