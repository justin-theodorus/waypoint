# Waypoint

Waypoint is a shared trip board that a group edits together, online or offline. Everyone's changes merge when they reconnect, with no conflict dialogs. Underneath is a custom CRDT with a Python reference and a TypeScript port.

It is at an early stage: you can sign in, create a trip, invite others with a link as editors or viewers, and plan its days and stops together, live. The Python and TypeScript cores also merge votes, travellers and expenses, but the board does not offer those yet. You can install it on a phone or laptop, and it opens with your trips when there is no connection. The browser saves the trip and your changes, and sends them when the connection is back, also after it was closed in between. Several tabs with the same trip stay in step, also offline, and share one connection. If your sign-in expires meanwhile, you can still read and change your trips, and sign in again to send the changes. If you lose the right to change a trip while you are offline, the board lists what was not accepted and lets you save it as a file. The owner can delete a trip for everyone. A trip with a long history opens from a recent snapshot, which the server builds in the background, and the operations after it.

[CONTEXT.md](CONTEXT.md) defines the words used here, and [docs/adr](docs/adr) records the technical decisions and their reasons.

## Layout

| Directory | Contents |
| --- | --- |
| `core/python` | CRDT core, the reference (`waypoint_core`) |
| `core/typescript` | CRDT core, the port (`@waypoint/core`). It does not depend on the board |
| `core/vectors` | Test vectors that both cores must pass |
| `server` | Sync server, FastAPI (`waypoint_server`) |
| `board` | Trip board, React and Vite (`@waypoint/board`) |
| `deploy` | Container image of the server, the proxy in front of several, and the setup of Prometheus and Grafana |
| `scripts` | Setup and checks, the same for people and CI |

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

This runs lint, format check, typecheck and tests for both languages, and browser tests against the built board. Every pull request must pass it in CI.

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

`scripts/with-services.sh` starts Postgres and Redis from `compose.yaml` for one command, on free ports, and removes them afterwards. The server's tests also build the server's image and start the Compose stack with two servers, Prometheus and Grafana, under a project name of its own. The cores' tests need neither: `uv run pytest core/python` and `pnpm --filter @waypoint/core test`.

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
uv run uvicorn --factory waypoint_server.app:create_app --reload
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

This also starts Prometheus and Grafana. The dashboard is at `http://127.0.0.1:3000`, or at the port in `WAYPOINT_GRAFANA_PORT`, and needs no sign-in, because only this machine can reach it. Give both profiles to `docker compose down --volumes` too. The dashboard shows:

| Metric | Meaning |
| --- | --- |
| `waypoint_propagation_seconds` | How long an edit takes to reach everyone else on the trip, as measured by the servers |
| `waypoint_rooms` | Trips that someone has open on this server. A trip that is open on two servers counts on both |
| `waypoint_connections` | Open WebSockets on this server |
| `waypoint_reconnects_total` | How often a replica came back after it had lost its connection. The dashboard shows it per minute. Opening or reloading a trip does not count, and neither does another tab taking over the connection. A connection that ended because the session expired, and comes back after a new sign-in, does not count either. Nor do the short connections that save or send changes of trips that are not open |
| `waypoint_operation_log_operations`, `waypoint_operation_log_bytes` | How many operations Postgres has, and the disk space they take with their indexes, for all trips. Every server reports the same |

Propagation latency is measured **from** when a server has read a message with operations from their author's connection **to** when a server has sent them to another connection on the trip, which can also be another tab of the author. Each message counts once for every connection that gets it, however many operations it has. That covers checking the operations, storing them in Postgres, relaying them and waiting behind earlier messages to the same connection. The label `path` says how they got there: `same_server` if both connections are on one server, and `redis` if they are on two. It does not cover:

- the network between browsers and servers, or the time that an operation was pending on its replica
- the time that a message waits because the server is still busy with an earlier one from the same connection
- operations that a member gets from Postgres, when catching up or because a message between servers got lost, for example while Redis is down

[ADR 0019](docs/adr/0019-propagation-is-measured-by-the-servers.md) has the reasons. Metrics contain no emails, names or IDs.

A server serves its metrics only if `WAYPOINT_METRICS_ADDRESS` is set, and then at that address, separately from the API. In Compose this is port 9464 of every server, which is not published and which the proxy does not pass on. Prometheus finds the servers by itself, also when their number changes.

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
| `WAYPOINT_METRICS_ADDRESS` | Where to serve metrics for Prometheus, such as `127.0.0.1:9464`. There is no sign-in, so it must be reachable only from a private network. Not served by default |
| `WAYPOINT_LOCAL` | `1` prints sign-in codes to the log when no mail server is set, and lets the session cookie travel over plain HTTP. Never set it on a public server |
| `FORWARDED_ALLOW_IPS` | Uvicorn's list of proxies to trust. Behind a proxy it must name that proxy, or everyone shares one rate limit. Never use `*`, which lets clients invent addresses |
