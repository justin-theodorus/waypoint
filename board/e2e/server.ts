import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

const STARTUP_TIMEOUT_MS = 20_000
const LOG_TIMEOUT_MS = 5_000
const root = fileURLToPath(new URL('../..', import.meta.url))

export interface RunningServer {
  /** Where the built board is, with the server behind it. */
  url: string
  /** The newest sign-in code in the log for this email. */
  loggedCode(email: string): Promise<string>
  /** Create a user without a code, and return the value of their session cookie. */
  createUser(email: string): Promise<string>
  addMember(tripId: string, email: string, role: 'editor' | 'viewer'): Promise<void>
  stop(): Promise<void>
}

/** Start a real server on the database in WAYPOINT_DATABASE_URL, and serve the built board. */
export async function startServer(): Promise<RunningServer> {
  await runCommand('migrate')

  const server = run('uvicorn', '--factory', 'waypoint_server.app:create_app', '--port', '0')
  const stopServer = async () => {
    if (server.process.exitCode !== null || server.process.signalCode !== null) return
    const exited = once(server.process, 'exit')
    server.process.kill()
    await exited
  }
  try {
    const target = await waitForLog(server, /running on (http:\S+)/, STARTUP_TIMEOUT_MS)
    const board = await preview({
      root: fileURLToPath(new URL('..', import.meta.url)),
      logLevel: 'warn',
      preview: { host: '127.0.0.1', port: 0, proxy: { '/api': { target, ws: true } } },
    })
    const url = board.resolvedUrls?.local[0]
    if (!url) throw new Error('the board has no URL')
    return {
      url,
      loggedCode: (email) =>
        waitForLog(server, new RegExp(`.*Sign-in code for ${email}: (\\d+)`, 's'), LOG_TIMEOUT_MS),
      createUser: async (email) => {
        const session = /"session": "([^"]+)"/.exec(await runCommand('create-user', email))?.[1]
        if (!session) throw new Error('create-user printed no session')
        return session
      },
      addMember: async (tripId, email, role) => {
        await runCommand('add-member', tripId, email, '--role', role)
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
async function runCommand(...args: string[]): Promise<string> {
  const running = run('waypoint-server', ...args)
  const [status] = await once(running.process, 'close')
  if (status !== 0) throw new Error(`${args[0]} failed:\n${running.log()}`)
  return running.log()
}

function run(...command: string[]): Running {
  const child = spawn('uv', ['run', '--no-sync', ...command], {
    cwd: root,
    env: { ...process.env, WAYPOINT_LOCAL: '1' },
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
