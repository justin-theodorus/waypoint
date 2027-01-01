import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

const STARTUP_TIMEOUT_MS = 20_000
const LOG_TIMEOUT_MS = 5_000
const SERVING = /running on (http:\S+)/
const root = fileURLToPath(new URL('../..', import.meta.url))

export interface RunningServer {
  /** Where the built board is, with the server behind it. */
  url: string
  /** The newest sign-in code in the log for this email. */
  loggedCode(email: string): Promise<string>
  /** Create a user without a code, and return the value of their session cookie. */
  createUser(email: string): Promise<string>
  addMember(tripId: string, email: string, role: 'editor' | 'viewer'): Promise<void>
  /** Make a trip look as if it had been created earlier. */
  backdateTrip(tripId: string, byMs: number): Promise<void>
  /** Have this member rename a new stop on day 1 this often. The last name is the given one. */
  addHistory(tripId: string, email: string, stopName: string, renames: number): Promise<void>
  /** The same, so often that the trip gets a snapshot. */
  addLongHistory(tripId: string, email: string, stopName: string): Promise<void>
  /** Have this member change the trip until it has so many operations, and a snapshot of them. */
  lengthenTrip(
    tripId: string,
    email: string,
    operations: number,
    kind?: 'planned' | 'added',
  ): Promise<void>
  buildSnapshot(tripId: string): Promise<void>
  /** The IDs of all operations of a trip in Postgres, as text. */
  storedOperations(tripId: string): Promise<string[]>
  /** The timestamp of each of them, by that ID. */
  storedTimestamps(tripId: string): Promise<Record<string, string>>
  /** Store an operation by this member that only a later version of the app can read. */
  storeNewerOperation(tripId: string, email: string): Promise<void>
  /** Stop the server and start it again at the same address. */
  restart(): Promise<void>
  stop(): Promise<void>
}

const LENGTHEN = 'server/simulation/long_trip.py'

const LIST_OPERATIONS = `
import json, os, sys, psycopg
with psycopg.connect(os.environ["WAYPOINT_DATABASE_URL"]) as database:
    rows = database.execute(
        "SELECT replica_id, seq FROM operations WHERE trip_id = %s", [sys.argv[1]]
    )
    print(json.dumps([f"{replica_id} {seq}" for replica_id, seq in rows]))
`

const LIST_TIMESTAMPS = `
import json, os, sys, psycopg
with psycopg.connect(os.environ["WAYPOINT_DATABASE_URL"]) as database:
    rows = database.execute(
        """
        SELECT replica_id, seq, operation #>> '{timestamp,wall_ms}',
            operation #>> '{timestamp,counter}'
        FROM operations WHERE trip_id = %s
        """,
        [sys.argv[1]],
    )
    print(json.dumps({f"{replica_id} {seq}": f"{ms} {counter}" for replica_id, seq, ms, counter in rows}))
`

const STORE_NEWER = `
import os, sys, uuid, psycopg
from psycopg.types.json import Jsonb
from waypoint_core import FORMAT_VERSION
trip_id, email, replica_id = sys.argv[1], sys.argv[2], uuid.uuid4().hex
with psycopg.connect(os.environ["WAYPOINT_DATABASE_URL"]) as database:
    database.execute(
        """
        INSERT INTO replicas (trip_id, replica_id, user_id, last_seq)
        SELECT %s, %s, id, 1 FROM users WHERE email = %s
        """,
        [trip_id, replica_id, email],
    )
    database.execute(
        "INSERT INTO operations (trip_id, replica_id, seq, operation) VALUES (%s, %s, 1, %s)",
        [trip_id, replica_id, Jsonb({"format_version": FORMAT_VERSION + 1})],
    )
`

const BACKDATE = `
import os, sys, psycopg
with psycopg.connect(os.environ["WAYPOINT_DATABASE_URL"]) as database:
    database.execute(
        """
        UPDATE operations SET operation = jsonb_set(operation, '{timestamp,wall_ms}',
            to_jsonb((operation #>> '{timestamp,wall_ms}')::bigint - %s::bigint))
        WHERE trip_id = %s
        """,
        [sys.argv[2], sys.argv[1]],
    )
`

const ADD_HISTORY = `
import asyncio, os, sys, psycopg
from waypoint_core import Replica
from waypoint_server.history import append_operations, now_ms
from waypoint_server.snapshots import OPERATIONS_PER_SNAPSHOT, load_replica, read_catch_up
from waypoint_server.users import find_or_create_user, new_id

async def main(trip_id, email, stop_name, renames=OPERATIONS_PER_SNAPSHOT + 1):
    url = os.environ["WAYPOINT_DATABASE_URL"]
    async with await psycopg.AsyncConnection.connect(url) as database:
        user = await find_or_create_user(database, email)
        stored = load_replica(await read_catch_up(database, trip_id, {}))
        replica = Replica(new_id(), user.id, stored.snapshot())
        before = replica.version_vector()
        stop = replica.add_stop(day=replica.trip().days[0].id, after=None, now_ms=now_ms()).id
        for number in range(int(renames) - 1):
            replica.set_stop_field(stop, "name", f"Name {number}", now_ms=now_ms())
        replica.set_stop_field(stop, "name", stop_name, now_ms=now_ms())
        appended = await append_operations(
            database, trip_id, user, replica.missing_from(before)
        )
        if appended.refusal:
            raise appended.refusal

asyncio.run(main(*sys.argv[1:]))
`

/**
 * Start a real server on the database in WAYPOINT_DATABASE_URL, with extra environment variables,
 * and serve the built board.
 */
export async function startServer(env: Record<string, string> = {}): Promise<RunningServer> {
  await runCommand('migrate')

  const serve = (port: string) => run(['waypoint-server', 'serve', '--port', port], env)
  let server = serve('0')
  const stopServer = async () => {
    if (server.process.exitCode !== null || server.process.signalCode !== null) return
    const exited = once(server.process, 'exit')
    server.process.kill()
    await exited
  }
  try {
    const target = await waitForLog(server, SERVING, STARTUP_TIMEOUT_MS)
    const board = await preview({
      root: fileURLToPath(new URL('..', import.meta.url)),
      logLevel: 'warn',
      preview: { host: '127.0.0.1', port: 0, proxy: { '/api': { target, ws: true } } },
    })
    const url = board.resolvedUrls?.local[0]
    if (!url) throw new Error('the board has no URL')
    const buildSnapshot = async (tripId: string) => {
      await runCommand('build-snapshot', tripId)
    }
    return {
      url,
      loggedCode: (email) =>
        waitForLog(server, new RegExp(`^.*Sign-in code for ${email}: (\\d+)`, 's'), LOG_TIMEOUT_MS),
      createUser: async (email) => {
        const session = /"session": "([^"]+)"/.exec(await runCommand('create-user', email))?.[1]
        if (!session) throw new Error('create-user printed no session')
        return session
      },
      addMember: async (tripId, email, role) => {
        await runCommand('add-member', tripId, email, '--role', role)
      },
      backdateTrip: async (tripId, byMs) => {
        await finish('python', '-c', BACKDATE, tripId, String(byMs))
      },
      addHistory: async (tripId, email, stopName, renames) => {
        await finish('python', '-c', ADD_HISTORY, tripId, email, stopName, String(renames))
      },
      addLongHistory: async (tripId, email, stopName) => {
        await finish('python', '-c', ADD_HISTORY, tripId, email, stopName)
        await buildSnapshot(tripId)
      },
      lengthenTrip: async (tripId, email, operations, kind = 'planned') => {
        await finish('python', LENGTHEN, tripId, email, String(operations), kind)
      },
      buildSnapshot,
      storedOperations: async (tripId) =>
        JSON.parse(await finish('python', '-c', LIST_OPERATIONS, tripId)) as string[],
      storedTimestamps: async (tripId) =>
        JSON.parse(await finish('python', '-c', LIST_TIMESTAMPS, tripId)) as Record<string, string>,
      storeNewerOperation: async (tripId, email) => {
        await finish('python', '-c', STORE_NEWER, tripId, email)
      },
      restart: async () => {
        await stopServer()
        server = serve(new URL(target).port)
        await waitForLog(server, SERVING, STARTUP_TIMEOUT_MS)
      },
      stop: async () => {
        await board.close()
        await stopServer()
      },
    }
  } catch (error) {
    await stopServer()
    throw error
  }
}

interface Running {
  process: ChildProcess
  log(): string
}

/** Run the waypoint-server command line to its end, and return what it printed. */
const runCommand = (...args: string[]) => finish('waypoint-server', ...args)

async function finish(...command: string[]): Promise<string> {
  const running = run(command)
  const [status] = await once(running.process, 'close')
  if (status !== 0) throw new Error(`${command.join(' ')} failed:\n${running.log()}`)
  return running.log()
}

function run(command: string[], env: Record<string, string> = {}): Running {
  const child = spawn('uv', ['run', '--no-sync', ...command], {
    cwd: root,
    env: { ...process.env, WAYPOINT_LOCAL: '1', WAYPOINT_COMPARE_INTERVAL_SECONDS: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const chunks: string[] = []
  const collect = (chunk: Buffer) => chunks.push(chunk.toString())
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  return { process: child, log: () => chunks.join('') }
}

async function waitForLog(running: Running, pattern: RegExp, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = pattern.exec(running.log())?.[1]
    if (found) return found
    if (running.process.exitCode !== null) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`the server did not log ${pattern}:\n${running.log()}`)
}
