# Waypoint

Waypoint is a shared trip board that a group edits together, online or offline. Everyone's changes merge when they reconnect, with no conflict dialogs. Underneath is a custom CRDT with a Python reference and a TypeScript port.

It is at an early stage: the Python core merges changes to a trip's name, start date and destination, and there is nothing to use yet.

[CONTEXT.md](CONTEXT.md) defines the words used here, and [docs/adr](docs/adr) records the technical decisions and their reasons.

## Layout

| Directory | Contents |
| --- | --- |
| `core/python` | CRDT core, the reference (`waypoint_core`) |
| `core/typescript` | CRDT core, the port (`@waypoint/core`). It does not depend on the board |
| `server` | Sync server, FastAPI (`waypoint_server`) |
| `board` | Trip board, React and Vite (`@waypoint/board`) |
| `scripts` | Setup and checks, the same for people and CI |

## Install

You need [uv](https://docs.astral.sh/uv/), [Node.js](https://nodejs.org) 22.13 or later, [pnpm](https://pnpm.io) and [Docker](https://docs.docker.com/get-docker/) with Compose. uv installs Python itself if it is missing.

```sh
git clone https://github.com/justin-theodorus/waypoint.git && cd waypoint
scripts/setup.sh
```

## Run the checks

```sh
scripts/check.sh
```

This runs lint, format check, typecheck and tests for both languages, and builds the board. Every pull request must pass it in CI.

To run one check at a time:

| | Python | TypeScript |
| --- | --- | --- |
| Lint | `uv run ruff check` | `pnpm lint` |
| Format check | `uv run ruff format --check` | `pnpm format:check` |
| Fix formatting | `uv run ruff format` | `pnpm format` |
| Typecheck | `uv run mypy` | `pnpm typecheck` |
| Tests | `scripts/with-services.sh uv run pytest` | `pnpm test` |

`scripts/with-services.sh` starts Postgres and Redis from `compose.yaml` for one command, on free ports, and removes them afterwards. The core's tests need neither: `uv run pytest core/python`.

The core's convergence test makes random changes on several replicas and delivers them in random orders with duplicates. It does a quick 200 runs by default, in CI too. To do more:

```sh
WAYPOINT_CONVERGENCE_RUNS=10000 uv run pytest core/python/tests/test_convergence.py
```

## Run it locally

```sh
docker compose up --detach --wait
export WAYPOINT_DATABASE_URL=postgresql://waypoint:waypoint@127.0.0.1:5432/waypoint
export WAYPOINT_REDIS_URL=redis://127.0.0.1:6379
uv run uvicorn --factory waypoint_server.app:create_app --reload
```

In another terminal, start the board with `pnpm --filter @waypoint/board dev`. `docker compose down --volumes` removes Postgres and Redis with their data. If port 5432 or 6379 is taken, set `WAYPOINT_POSTGRES_PORT` or `WAYPOINT_REDIS_PORT`.
