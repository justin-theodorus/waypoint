import { idKey, type Operation, Replica, type Trip } from '@waypoint/core'
import { helloMessage, opsMessage, readServerMessage, type ServerMessage } from '@/trip/messages'

const RECONNECT_DELAY_MS = 1_000
// The server refuses longer messages.
const MAX_OPERATIONS_PER_MESSAGE = 100
const REPLICA_ID_BYTES = 16

/** Unreadable means that the server sent something this version of the app does not understand. */
export type TripStatus = 'connecting' | 'live' | 'signed-out' | 'no-access' | 'unreadable'

export interface TripState {
  readonly status: TripStatus
  /** Null until the trip has arrived. */
  readonly trip: Trip | null
  /** Whether the server refused the last change made here. */
  readonly isChangeRefused: boolean
}

/**
 * Keeps one trip in step with the server, as a new replica that lives as long as the page does.
 *
 * Changes show here at once and are sent until the server has acknowledged them.
 */
export class TripSync {
  private readonly tripId: string
  private readonly userId: string
  private replica: Replica
  private pending: readonly Operation[] = []
  private socket: WebSocket | null = null
  private reconnecting: ReturnType<typeof setTimeout> | undefined
  private state: TripState = { status: 'connecting', trip: null, isChangeRefused: false }
  private readonly listeners = new Set<() => void>()

  constructor(tripId: string, userId: string) {
    this.tripId = tripId
    this.userId = userId
    this.replica = newReplica(userId)
  }

  readonly getState = (): TripState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Connect and stay connected. Returns a function that disconnects. */
  connect(): () => void {
    this.open()
    return () => this.disconnect()
  }

  /** Make a change here, and send its operations together. */
  change(make: (replica: Replica, nowMs: number) => void): void {
    const before = this.replica.versionVector()
    try {
      make(this.replica, Date.now())
    } finally {
      // Also after a failure halfway, because the server refuses anything that follows a gap.
      const operations = this.replica.missingFrom(before)
      this.pending = [...this.pending, ...operations]
      this.update({ trip: this.replica.trip() })
      if (this.state.status === 'live') this.send(operations)
    }
  }

  private open(): void {
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/sync`)
    this.socket = socket
    socket.addEventListener('open', () => {
      socket.send(helloMessage(this.tripId, this.replica.versionVector()))
    })
    socket.addEventListener('message', (event) => {
      if (this.socket === socket) this.read(event.data)
    })
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return
      this.update({ status: 'connecting' })
      this.reconnecting = setTimeout(() => this.open(), RECONNECT_DELAY_MS)
    })
  }

  private disconnect(): void {
    clearTimeout(this.reconnecting)
    const socket = this.socket
    this.socket = null
    socket?.close()
  }

  private stop(status: TripStatus): void {
    this.disconnect()
    this.update({ status })
  }

  private read(data: unknown): void {
    let message
    try {
      message = readServerMessage(data)
    } catch (error) {
      console.error('Unreadable message from the server', error)
      this.stop('unreadable')
      return
    }
    this.handle(message)
  }

  private handle(message: ServerMessage): void {
    switch (message.type) {
      case 'catchup':
        this.replica.receive(message.ops)
        this.update({ status: 'live', trip: this.replica.trip() })
        // The server may have some of these already, which has no effect.
        this.send(this.pending)
        break
      case 'ops':
        this.replica.receive(message.ops)
        // Before the catch-up, the trip is not complete enough to show.
        if (this.state.trip) this.update({ trip: this.replica.trip() })
        break
      case 'ack': {
        const acknowledged = new Set(message.opIds.map(idKey))
        this.pending = this.pending.filter(({ id }) => !acknowledged.has(idKey(id)))
        this.update({ isChangeRefused: false })
        break
      }
      case 'error':
        this.handleError(message)
        break
      default:
        message satisfies never
    }
  }

  private handleError({ code, message }: { code: string; message: string }): void {
    switch (code) {
      case 'signed_out':
        this.stop('signed-out')
        break
      case 'no_access':
        this.stop('no-access')
        break
      case 'rejected':
      case 'refused':
        this.startAgain()
        break
      default:
        console.error('The server ended the connection', code, message)
        this.stop('unreadable')
    }
  }

  /** Drop what the server did not accept, and never use this replica's ID again (ADR 0004). */
  private startAgain(): void {
    this.disconnect()
    this.replica = newReplica(this.userId)
    this.pending = []
    this.update({ status: 'connecting', trip: null, isChangeRefused: true })
    this.open()
  }

  private send(operations: readonly Operation[]): void {
    for (let start = 0; start < operations.length; start += MAX_OPERATIONS_PER_MESSAGE) {
      this.socket?.send(opsMessage(operations.slice(start, start + MAX_OPERATIONS_PER_MESSAGE)))
    }
  }

  private update(change: Partial<TripState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}

function newReplica(userId: string): Replica {
  // Not crypto.randomUUID, which browsers offer only over HTTPS and on localhost.
  const bytes = crypto.getRandomValues(new Uint8Array(REPLICA_ID_BYTES))
  const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return new Replica(id, userId)
}
