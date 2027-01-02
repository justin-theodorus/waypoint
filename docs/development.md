# Working on Waypoint

How to set up a checkout, run the checks and start the parts one by one. To only try Waypoint, you need none of this: see the [README](../README.md). [CONTEXT.md](../CONTEXT.md) defines the words used here, and [design.md](design.md) explains how Waypoint works.

## Layout

| Directory | Contents |
| --- | --- |
| `core/python` | CRDT core, the reference (`waypoint_core`) |
| `core/typescript` | CRDT core, the port (`@waypoint/core`). It does not depend on the board |
| `core/vectors` | Test vectors that both cores must pass |
| `server` | Sync server, FastAPI (`waypoint_server`), and in `server/loadtest` its load test |
| `board` | Trip board, React and Vite (`@waypoint/board`) |
| `server/simulation` | Simulated members, on the Python core and the real protocol, the users and trips of the chaos and load tests, trips with a long history, and the sample trip |
| `server/chaos` | Chaos tests |
| `compose.yaml`, `compose.try.yaml` | Postgres, Redis and the servers in Docker, and everything together with the sample trip |
| `deploy` | Container images of the server and of the board, the proxy in front of both, and the setup of Prometheus, Tempo, Grafana and Toxiproxy. `deploy/kind` runs the servers on Kubernetes, and `deploy/aws` everything [on AWS](aws.md) |
| `scripts` | Setup, checks, the load test and the test of `compose.try.yaml`, the same for people and CI |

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

If a browser test fails in CI, the run keeps its trace in the artifact `browser-traces`. Open it with `pnpm --filter @waypoint/board exec playwright show-trace <absolute path to trace.zip>`.

The browser tests use Chromium. Those about installing the app, expired sessions and storage also pass in WebKit, the engine of Safari:

```sh
pnpm --filter @waypoint/board exec playwright install webkit
scripts/with-services.sh pnpm test:browser install expired-session storage-warning --browser=webkit
```

The benchmark below passes there too, as `benchmark`.

`scripts/with-services.sh` starts Postgres and Redis from `compose.yaml` for one command, on free ports, and removes them afterwards. The server's tests also build the server's image and start the Compose stack with two servers, Prometheus, Tempo and Grafana, under a project name of its own. The cores' tests need neither: `uv run pytest core/python` and `pnpm --filter @waypoint/core test`.

`scripts/try-test.sh` runs the command that the README gives to people who want to try Waypoint, signs in as the sample people in a browser and removes everything again. It has a CI job of its own. With `--screenshots` it takes the pictures in `docs/images` instead.

The convergence tests make random changes on several replicas and deliver them in random orders with duplicates. In one test all replicas are Python, and in the other Python and TypeScript replicas exchange operations and snapshots, which needs Node.js. Each does a quick 200 runs by default, in CI too, or as many as `WAYPOINT_CONVERGENCE_RUNS` says. To do a very large number of runs in Python, on half of the processors, and report how many converged:

```sh
uv run python core/python/tests/converge.py 100000
```

`--jobs` sets how many processes it uses. It stops at the first run that does not converge and exits non-zero. The same for the test with both languages:

```sh
PYTHONPATH=core/python/tests uv run python -c "import converge; converge.TEST = converge.TEST.replace('Test', 'TestCrossLanguage'); converge.main()" 100000
```

[measurements.md](measurements.md#whether-replicas-converge) has the results of our largest runs.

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

## Try it without a network

`pnpm --filter @waypoint/board dev` does not work offline, because only the built board has the service worker that keeps the app in the browser. Build and serve it instead:

```sh
pnpm --filter @waypoint/board build
pnpm --filter @waypoint/board preview
```

Open the address it prints and sign in. Once your trips are listed, stop the preview or turn off the network in the browser's developer tools, and reload. Browsers allow installing and opening offline only on `localhost`, `127.0.0.1` and over HTTPS, so a phone needs an HTTPS address.

## Use another base map

The map shows [OpenFreeMap](https://openfreemap.org), which needs no key. To use another one, give the address of its MapLibre style when you build the board or start it with `dev`:

```sh
WAYPOINT_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/positron pnpm --filter @waypoint/board build
```

The style says where its tiles are and whom to credit, and the map shows the credits. Without a connection only the base map is missing, not the pins. [ADR 0032](adr/0032-the-pins-work-without-the-base-map.md) has the reasons.

## Measure how long a large offline session takes to merge

```sh
pnpm --filter @waypoint/board build
pnpm --filter @waypoint/board preview --host
```

Open `/benchmark.html` at the address it prints and choose Start. The page needs neither a server nor a sign-in, and keeps what it saves apart from your trips. To measure a phone, connect it to the same network as the computer and open the address printed under Network, such as `http://192.168.1.20:4173/benchmark.html`. This page works there without HTTPS.

It makes a trip with 10,000 operations. The last 1,000 of them are made while another person makes 1,000 more offline. Then it measures how long these take to merge into a copy of the trip, several times, and shows the median, the spread, each step and the settings. You can change the numbers. The time runs from the message with the operations, as text, until the merged trip can be shown and is saved in IndexedDB. The network and drawing the board are not part of it. The code is in `board/src/benchmark`, and `board/e2e/benchmark.spec.ts` runs it in an automated browser.

Close other apps before you measure, and give the browser and the device with every number.

## Measure how long a large trip takes to open

```sh
scripts/with-services.sh pnpm --filter @waypoint/board measure:open
```

This starts a server with a database of its own, makes trips of several sizes, opens each in Chromium and prints a table. It measures the time until the stops are drawn and the page reacts, once in a browser that has never seen the trip and once from the copy in that browser, and how long the server takes to list a user's trips when this is the only one. `planned` trips have 300 stops that were changed again and again. `added` ones have nothing but stops, far more than the board allows, as only a changed app could make them. `WAYPOINT_TRIPS="5000 planned, 5000 added"` and `WAYPOINT_RUNS=5` in front of the command set the trips and how often each is opened. The limit on the size of a trip follows from this ([ADR 0034](adr/0034-a-trip-has-a-largest-number-of-operations.md)).
