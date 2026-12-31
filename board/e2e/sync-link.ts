import type { BrowserContext, WebSocketRoute } from '@playwright/test'

interface OperationJson {
  id: { replica_id: string; seq: number }
  timestamp: { wall_ms: number }
}

interface Message {
  type: string
  snapshot?: object
  ops?: OperationJson[]
  op_ids?: OperationJson['id'][]
  is_reconnect?: boolean
}

/** The connections to the sync server from every page of one browser, to cut and to listen to. */
export class SyncLink {
  /** Whether acknowledgements get lost on the way. */
  losesAcks = false
  /** Whether news of a changed role gets lost on the way. */
  losesRoles = false
  /** Whether the next operations from the server get lost, as between two servers. */
  losesNextOperations = false
  /** Whether the connection is cut once the server has said that something is wrong. */
  cutsAfterErrors = false
  private isCut = false
  private open: WebSocketRoute[] = []
  private messages: { from: 'server' | 'board'; message: Message }[] = []

  static async of(context: BrowserContext): Promise<SyncLink> {
    const link = new SyncLink()
    await context.routeWebSocket('**/api/sync', (socket) => link.connect(socket))
    return link
  }

  async cut(): Promise<void> {
    this.isCut = true
    const sockets = this.open
    this.open = []
    await Promise.all(sockets.map((socket) => socket.close()))
  }

  restore(): void {
    this.isCut = false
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

  /** How many connections are open now. */
  openCount = () => this.open.length

  private connect(socket: WebSocketRoute): Promise<void> | void {
    if (this.isCut) return socket.close()
    const upstream = socket.connectToServer()
    this.open.push(socket)
    socket.onClose(() => {
      this.open = this.open.filter((each) => each !== socket)
      void upstream.close()
    })
    socket.onMessage((data) => {
      this.messages.push({ from: 'board', message: JSON.parse(data.toString()) as Message })
      upstream.send(data)
    })
    upstream.onMessage((data) => {
      const message = JSON.parse(data.toString()) as Message
      this.messages.push({ from: 'server', message })
      if (message.type === 'ack' && this.losesAcks) return
      if (message.type === 'role' && this.losesRoles) return
      if (message.type === 'ops' && this.losesNextOperations) {
        this.losesNextOperations = false
        return
      }
      if (message.type === 'error' && this.cutsAfterErrors) this.isCut = true
      socket.send(data)
    })
  }
}

const asText = ({ replica_id, seq }: OperationJson['id']) => `${replica_id} ${seq}`
export const replicaOf = (id: string | undefined) => id?.split(' ')[0]
