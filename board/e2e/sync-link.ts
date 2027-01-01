import type { BrowserContext, WebSocketRoute } from '@playwright/test'

interface OperationJson {
  id: { replica_id: string; seq: number }
  timestamp: { wall_ms: number; counter: number }
  change: { type: string; [field: string]: unknown }
}

interface Message {
  type: string
  snapshot?: object
  ops?: OperationJson[]
  op_ids?: OperationJson['id'][]
  is_reconnect?: boolean
  code?: string
  server_time?: number
}

/** The connections to the sync server from every page of one browser, to cut and to listen to. */
export class SyncLink {
  /** Whether acknowledgements get lost on the way. */
  losesAcks = false
  /** Whether news of a changed role gets lost on the way. */
  losesRoles = false
  /** Whether the next operations from the server get lost, as between two servers. */
  losesNextOperations = false
  /** Whether nothing arrives of what others do, or that they did anything. */
  losesNews = false
  /** Whether the connection is cut once the server has said that something is wrong. */
  cutsAfterErrors = false
  /** How often the board tried to connect. */
  attempts = 0
  /** Whether operations from the board stay on the way, also when the connection is cut. */
  holdsOperations = false
  /** Whether the next catch-up is one from two minutes before the first, as in a tab that slept. */
  isNextCatchUpLate = false
  private held: (() => void)[] = []
  private isCut = false
  private open: WebSocketRoute[] = []
  private readonly context: BrowserContext
  private messages: { from: 'server' | 'board'; message: Message }[] = []

  private constructor(context: BrowserContext) {
    this.context = context
  }

  static async of(context: BrowserContext): Promise<SyncLink> {
    const link = new SyncLink(context)
    await context.routeWebSocket('**/api/sync', (socket) => link.connect(socket))
    return link
  }

  async cut(): Promise<void> {
    this.isCut = true
    await this.drop()
  }

  /** Close the connections that are open, but let new ones through. */
  async drop(): Promise<void> {
    const sockets = this.open
    this.open = []
    await Promise.all(sockets.map((socket) => socket.close()))
  }

  /** Let connections through again, and tell the pages as a browser does. */
  restore(): void {
    this.isCut = false
    for (const page of this.context.pages()) {
      // A page that is closing does not need to know.
      page.evaluate("void window.dispatchEvent(new Event('online'))").catch(() => {})
    }
  }

  /** Let the held operations arrive, in the order in which they were sent. */
  releaseOperations(): void {
    this.holdsOperations = false
    for (const arrive of this.held.splice(0)) arrive()
  }

  /** Forget what was sent so far. */
  clear(): void {
    this.messages = []
  }

  /** The IDs of the operations that arrived, as text. */
  received = () => this.operations('server').map(({ id }) => asText(id))
  /** The IDs of the operations that the board sent, as text. */
  sent = () => this.operations('board').map(({ id }) => asText(id))
  helloCount = () => this.messages.filter(({ message }) => message.type === 'hello').length
  catchUpCount = () => this.messages.filter(({ message }) => message.type === 'catchup').length
  /** What the board said each time it connected, whether it had been connected before. */
  reconnects = () =>
    this.messages
      .filter(({ message }) => message.type === 'hello')
      .map(({ message }) => message.is_reconnect)
  snapshotCount = () => this.messages.filter(({ message }) => message.snapshot).length
  /** When the operations that the board sent were made. */
  sentTimes = () => this.operations('board').map(({ timestamp }) => timestamp.wall_ms)
  /** What the operations that the board sent change. */
  sentChanges = () => this.operations('board').map(({ change }) => change)
  /** What the server said was wrong. */
  errors = () =>
    this.messages
      .filter(({ message }) => message.type === 'error')
      .map(({ message }) => message.code)
  /** The operations that the board sent with different timestamps, which must never happen. */
  sentDifferently = () => {
    const sent = this.operations('board')
    const versions = new Set(sent.map(({ id, timestamp }) => JSON.stringify([id, timestamp])))
    const ids = [...versions].map((version) => version.slice(0, version.indexOf('}')))
    return ids.filter((id, index) => ids.indexOf(id) !== index)
  }
  /** The IDs of the operations that the server acknowledged, also if that got lost. */
  acknowledged = () =>
    this.messages
      .filter(({ from }) => from === 'server')
      .flatMap(({ message }) => message.op_ids ?? [])
      .map(asText)

  private operations(sender: 'server' | 'board'): OperationJson[] {
    return this.messages
      .filter(({ from }) => from === sender)
      .flatMap(({ message }) => message.ops ?? [])
  }

  private lateCatchUp(): string {
    const first = this.messages.find(({ message }) => message.type === 'catchup')?.message
    return JSON.stringify({ ...first, server_time: (first?.server_time ?? 0) - 2 * 60_000 })
  }

  /** How many connections are open now. */
  openCount = () => this.open.length

  private connect(socket: WebSocketRoute): Promise<void> | void {
    this.attempts += 1
    if (this.isCut) return socket.close()
    const upstream = socket.connectToServer()
    this.open.push(socket)
    socket.onClose(() => {
      this.open = this.open.filter((each) => each !== socket)
      if (!this.holdsOperations) void upstream.close()
    })
    socket.onMessage((data) => {
      const message = JSON.parse(data.toString()) as Message
      this.messages.push({ from: 'board', message })
      if (message.type === 'ops' && this.holdsOperations) this.held.push(() => upstream.send(data))
      else upstream.send(data)
    })
    upstream.onMessage((data) => {
      const message = JSON.parse(data.toString()) as Message
      this.messages.push({ from: 'server', message })
      if (message.type === 'ack' && this.losesAcks) return
      if (message.type === 'role' && this.losesRoles) return
      if ((message.type === 'ops' || message.type === 'vector') && this.losesNews) return
      if (message.type === 'ops' && this.losesNextOperations) {
        this.losesNextOperations = false
        return
      }
      if (message.type === 'error' && this.cutsAfterErrors) this.isCut = true
      if (message.type === 'catchup' && this.isNextCatchUpLate) {
        this.isNextCatchUpLate = false
        socket.send(this.lateCatchUp())
        return
      }
      socket.send(data)
    })
  }
}

const asText = ({ replica_id, seq }: OperationJson['id']) => `${replica_id} ${seq}`
export const replicaOf = (id: string | undefined) => id?.split(' ')[0]
