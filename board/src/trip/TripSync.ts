import {
  idKey,
  InvalidOperationError,
  type Operation,
  type Replica,
  type Snapshot,
  type Trip,
} from '@waypoint/core'
import type { Role } from '@/api'
import { LocalTrip } from '@/offline/LocalTrip'
import {
  helloMessage,
  opsMessage,
  readServerMessage,
  type ServerMessage,
  vectorMessage,
} from '@/trip/messages'

const RECONNECT_DELAY_MS = 1_000
// The server refuses longer messages.
const MAX_OPERATIONS_PER_MESSAGE = 100

/**
 * Unreadable means that the server or the saved copy has something this version of the app does not
 * understand.
 */
export type TripStatus = 'open' | 'signed-out' | 'no-access' | 'unreadable' | 'no-storage'

/** Online means that nothing is pending. */
export type ConnectionStatus = 'offline' | 'syncing' | 'online'

export interface TripState {
  readonly status: TripStatus
  readonly connection: ConnectionStatus
  /** Null until the trip has arrived for the first time. */
  readonly trip: Trip | null
  /** What the user may do on the trip, as the server last said. Null until it has. */
  readonly role: Role | null
  /** Why the last change made here is not on the trip, if it is not. */
  readonly failedChange: 'refused' | 'unsaved' | null
}

interface Options {
  /** Without a page to say so, what the server refuses stays pending until the trip is opened. */
  readonly isInBackground?: boolean
}

/**
 * Keeps one trip in step with the server, from the copy in this browser.
 *
 * Changes are saved here, then shown, then sent until the server has acknowledged them.
 */
export class TripSync {
  private readonly tripId: string
  private readonly userId: string
  private readonly isInBackground: boolean
  private local: LocalTrip | null = null
  private isStarted = false
  private socket: WebSocket | null = null
  private isCaughtUp = false
  // Those that came before the catch-up, without which they are not a complete trip.
  private early: readonly Operation[] = []
  private unsavedChanges = 0
  private reconnecting: ReturnType<typeof setTimeout> | undefined
  // Whatever touches the copy waits for its turn here.
  private queue: Promise<void> = Promise.resolve()
  private state: TripState = {
    status: 'open',
    connection: navigator.onLine ? 'syncing' : 'offline',
    trip: null,
    role: null,
    failedChange: null,
  }
  private readonly listeners = new Set<() => void>()

  constructor(tripId: string, userId: string, { isInBackground = false }: Options = {}) {
    this.tripId = tripId
    this.userId = userId
    this.isInBackground = isInBackground
  }

  readonly getState = (): TripState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Connect and stay connected. Returns a function that disconnects. */
  connect(): () => void {
    this.isStarted = true
    window.addEventListener('offline', this.onOffline)
    void this.enqueue(async () => {
      if (!this.local) await this.openCopy()
      this.openSocket()
    })
    return () => this.disconnect()
  }

  /**
   * Make a change here and send its operations together. If it fails, none of it is kept.
   *
   * It is made and shown once earlier ones are saved, so it must read the trip from the replica.
   * Returns whether it was saved, after showing it.
   */
  async change(make: (replica: Replica, nowMs: number) => void): Promise<boolean> {
    let isSaved = false
    this.unsavedChanges += 1
    this.showProgress()
    await this.enqueue(async () => {
      this.unsavedChanges -= 1
      if (!this.local) return
      const { replicaId } = this.local
      const known = new Set(this.local.pending.map(({ id }) => idKey(id)))
      try {
        await this.local.change(make)
      } catch (error) {
        console.error('A change could not be saved', error)
        this.closeSocket()
        await this.openCopy()
        this.update({ failedChange: 'unsaved' })
        this.openSocket()
        return
      }
      isSaved = true
      this.update({ trip: this.local.trip(), failedChange: null })
      if (this.local.replicaId !== replicaId) {
        this.closeSocket()
        this.openSocket()
        return
      }
      // Also those of other tabs, because the server refuses anything that follows a gap.
      const unsent = this.local.pending.filter(({ id }) => !known.has(idKey(id)))
      if (this.isCaughtUp) this.send(unsent)
      this.showProgress()
    })
    return isSaved
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task).catch((error: unknown) => {
      console.error('The copy in this browser cannot be used', error)
      this.stop(error instanceof InvalidOperationError ? 'unreadable' : 'no-storage')
    })
    return this.queue
  }

  private async openCopy(): Promise<void> {
    this.local = null
    this.local = await LocalTrip.open(this.tripId, this.userId)
    // If the copy was lost, what is shown stays until the trip has arrived again.
    this.update({
      trip: this.local.trip() ?? this.state.trip,
      role: this.state.role ?? this.local.savedRole,
    })
  }

  private openSocket(): void {
    const { local } = this
    if (!local || !this.isStarted || this.socket) return
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/sync`)
    this.socket = socket
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return
      this.update({ connection: 'syncing' })
      socket.send(helloMessage(this.tripId, this.userId, local.versionVector()))
    })
    socket.addEventListener('message', (event) => {
      void this.enqueue(async () => {
        if (this.socket === socket) await this.read(event.data, local)
      })
    })
    socket.addEventListener('close', () => {
      if (this.socket === socket) this.reconnect()
    })
  }

  private closeSocket(): void {
    clearTimeout(this.reconnecting)
    const { socket } = this
    this.socket = null
    this.isCaughtUp = false
    this.early = []
    socket?.close()
  }

  private reconnect(): void {
    this.closeSocket()
    this.update({ connection: 'offline' })
    this.reconnecting = setTimeout(() => this.openSocket(), RECONNECT_DELAY_MS)
  }

  /** The browser keeps the socket for a while when the network goes, but nothing gets through. */
  private readonly onOffline = (): void => {
    if (this.socket) this.reconnect()
  }

  private disconnect(): void {
    this.isStarted = false
    window.removeEventListener('offline', this.onOffline)
    this.closeSocket()
  }

  private stop(status: TripStatus): void {
    this.disconnect()
    this.update({ status, connection: 'offline' })
  }

  private async read(data: unknown, local: LocalTrip): Promise<void> {
    let message
    try {
      message = readServerMessage(data)
    } catch (error) {
      console.error('Unreadable message from the server', error)
      this.stop('unreadable')
      return
    }
    await this.handle(message, local)
  }

  private async handle(message: ServerMessage, local: LocalTrip): Promise<void> {
    switch (message.type) {
      case 'catchup': {
        const { socket } = this
        // An acknowledgement may have been lost with the last connection.
        await local.acknowledge(message.versionVector)
        // The connection may have been lost meanwhile. The next one gets a catch-up of its own.
        if (this.socket !== socket) break
        this.isCaughtUp = true
        this.send(local.pending)
        await Promise.all([
          this.setRole(message.role, local),
          this.receive([...message.ops, ...this.early], local, message.snapshot),
        ])
        this.early = []
        break
      }
      case 'ops':
        if (this.isCaughtUp) await this.receive(message.ops, local)
        else this.early = [...this.early, ...message.ops]
        break
      case 'vector': {
        const own = local.versionVector()
        // A message between servers may have been lost (ADR 0007).
        if (Object.entries(message.versionVector).some(([id, seq]) => seq > (own[id] ?? 0)))
          this.socket?.send(vectorMessage(own))
        break
      }
      case 'role':
        await this.setRole(message.role, local)
        break
      case 'ack':
        // The server stores the operations of a replica in order, so the last one covers the rest.
        await local.acknowledge(
          Object.fromEntries(message.opIds.map(({ replicaId, seq }) => [replicaId, seq])),
        )
        break
      case 'error':
        await this.handleError(message, local)
        break
      default:
        message satisfies never
    }
    this.showProgress()
  }

  private showProgress(): void {
    if (!this.isCaughtUp) return
    const isDone = this.unsavedChanges === 0 && this.local?.pending.length === 0
    this.update({ connection: isDone ? 'online' : 'syncing' })
  }

  private async receive(
    operations: readonly Operation[],
    local: LocalTrip,
    snapshot: Snapshot | null = null,
  ): Promise<void> {
    const saving = local.receive(operations, snapshot)
    this.update({ trip: local.trip() })
    try {
      await saving
    } catch (error) {
      // They are shown, and will be missing from the copy until the next catch-up.
      console.error('Operations from the server could not be saved', error)
    }
  }

  private async setRole(role: Role, local: LocalTrip): Promise<void> {
    this.update({ role })
    try {
      await local.saveRole(role)
    } catch (error) {
      // It is applied, and comes again with the next catch-up.
      console.error('The role could not be saved', error)
    }
  }

  private async handleError(
    { code, message }: { code: string; message: string },
    local: LocalTrip,
  ): Promise<void> {
    switch (code) {
      case 'signed_out':
        this.stop('signed-out')
        break
      case 'no_access':
        this.stop('no-access')
        break
      case 'rejected':
      case 'refused':
        if (this.isInBackground) {
          console.warn('Pending operations were not accepted', this.tripId, message)
          this.disconnect()
          await local.retire()
          break
        }
        // Drop what the server did not accept (ADR 0004).
        this.closeSocket()
        await local.startAgain()
        this.update({ connection: 'syncing', trip: local.trip(), failedChange: 'refused' })
        this.openSocket()
        break
      default:
        console.error('The server ended the connection', code, message)
        this.stop('unreadable')
    }
  }

  private send(operations: readonly Operation[]): void {
    for (const batch of inBatches(operations)) this.socket?.send(opsMessage(batch))
  }

  private update(change: Partial<TripState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}

/** In the same order, and each with operations of one replica only, as the server wants them. */
function inBatches(operations: readonly Operation[]): Operation[][] {
  const batches: Operation[][] = []
  for (const operation of operations) {
    const batch = batches.at(-1)
    const isFull = batch?.length === MAX_OPERATIONS_PER_MESSAGE
    if (!batch || isFull || batch[0]?.id.replicaId !== operation.id.replicaId) {
      batches.push([operation])
    } else {
      batch.push(operation)
    }
  }
  return batches
}
