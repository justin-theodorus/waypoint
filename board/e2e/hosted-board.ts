import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview, type PreviewServer } from 'vite'
import type { RunningServer } from './server.ts'

const root = fileURLToPath(new URL('..', import.meta.url))

/** The built board at an address of its own, which can go away and get a new version. */
export class HostedBoard {
  private readonly server: RunningServer
  private readonly directory: string
  private running: PreviewServer | null = null
  private port = 0

  private constructor(server: RunningServer, directory: string) {
    this.server = server
    this.directory = directory
  }

  /** Serve a copy of what was built, by default by the command that runs the tests. */
  static async start(
    server: RunningServer,
    directory: string,
    built = join(root, 'dist'),
  ): Promise<HostedBoard> {
    await cp(built, directory, { recursive: true })
    const board = new HostedBoard(server, directory)
    await board.start()
    return board
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/`
  }

  /** Again at the same address, if it was stopped. */
  async start(): Promise<void> {
    this.running = await preview({
      root,
      logLevel: 'warn',
      build: { outDir: this.directory },
      preview: {
        host: '127.0.0.1',
        port: this.port,
        strictPort: this.port !== 0,
        proxy: { '/api': { target: this.server.url, ws: true } },
      },
    })
    const address = this.running.httpServer.address()
    if (!address || typeof address === 'string') throw new Error('the board has no port')
    this.port = address.port
  }

  async stop(): Promise<void> {
    await this.running?.close()
    this.running = null
  }

  /** Put another version there, whose page has this title. */
  async release(title: string): Promise<void> {
    await this.edit('index.html', /<title>.*<\/title>/, `<title>${title}</title>`)
    await this.edit('sw.js', /(url:"index\.html",revision:")[^"]+/, `$1${title}`)
  }

  private async edit(name: string, pattern: RegExp, replacement: string): Promise<void> {
    const path = join(this.directory, name)
    const before = await readFile(path, 'utf8')
    const after = before.replace(pattern, replacement)
    if (after === before) throw new Error(`${name} does not match ${pattern}`)
    await writeFile(path, after)
  }
}
