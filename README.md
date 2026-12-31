# Waypoint

Waypoint is a shared trip board that a group edits together, online or offline. Everyone's changes merge when they reconnect, with no conflict dialogs. Underneath is a custom CRDT with a Python reference and a TypeScript port.

It is at an early stage: you can sign in, create a trip, invite others with a link as editors or viewers, and plan its days and stops together, live. The Python and TypeScript cores also merge votes, travellers and expenses, but the board does not offer those yet. An open trip keeps working without a connection. The browser saves the trip and your changes, and sends them when the connection is back, also after it was closed in between. Several tabs with the same trip stay in step, also offline, and share one connection. Opening the app itself still needs a connection. A trip with a long history opens from a recent snapshot, which the server builds in the background, and the operations after it.

[CONTEXT.md](CONTEXT.md) defines the words used here, and [docs/adr](docs/adr) records the technical decisions and their reasons.

## Layout

| Directory | Contents |
| --- | --- |
| `core/python` | CRDT core, the reference (`waypoint_core`) |
| `core/typescript` | CRDT core, the port (`@waypoint/core`). It does not depend on the board |
| `core/vectors` | Test vectors that both cores must pass |
| `server` | Sync server, FastAPI (`waypoint_server`) |
| `board` | Trip board, React and Vite (`@waypoint/board`) |
| `deploy` | Container image of the server, and the proxy in front of several |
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

`scripts/with-services.sh` starts Postgres and Redis from `compose.yaml` for one command, on free ports, and removes them afterwards. The server's tests also build the server's image and start the Compose stack with two servers, under a project name of its own. The cores' tests need neither: `uv run pytest core/python` and `pnpm --filter @waypoint/core test`.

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

### Run several servers

```sh
docker compose --profile servers up --build --detach --wait
```

This starts two sync servers behind one address, `http://127.0.0.1:8080`. Any of them serves any trip, and the proxy sends each connection to one of those that are running. `WAYPOINT_SERVERS` sets how many there are, and `WAYPOINT_PORT` the port. To use them, start the board with `WAYPOINT_SERVER_URL=http://127.0.0.1:8080 pnpm --filter @waypoint/board dev`. Sign-in codes are in `docker compose --profile servers logs server`, and `docker compose --profile servers down --volumes` removes everything.

A proxy of your own must pass the `Host` header on, because a server accepts live connections only from pages of the same address.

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
| `WAYPOINT_LOCAL` | `1` prints sign-in codes to the log when no mail server is set, and lets the session cookie travel over plain HTTP. Never set it on a public server |
| `FORWARDED_ALLOW_IPS` | Uvicorn's list of proxies to trust. Behind a proxy it must name that proxy, or everyone shares one rate limit. Never use `*`, which lets clients invent addresses |
