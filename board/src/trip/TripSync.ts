import {
  type Deleted,
  idKey,
  InvalidOperationError,
  isTooFarAhead,
  type Operation,
  type Replica,
  type ServerClock,
  type Trip,
} from '@waypoint/core'
import type { Role } from '@/api'
import { LocalTrip, type Received, type VersionVector } from '@/offline/LocalTrip'
import { TripPresence } from '@/presence/TripPresence'
import { Backoff } from '@/trip/Backoff'
import {
  helloMessage,
  opsMessage,
  presenceMessage,
  readServerMessage,
  type ServerMessage,
  vectorMessage,
} from '@/trip/messages'
import { type AnswerTimes, readServerClock } from '@/trip/serverClock'
import { readTabMessage, type TabMessage, writeTabMessage } from '@/trip/tabMessages'
import { TripTabs } from '@/trip/TripTabs'

// The server refuses longer messages.
const MAX_OPERATIONS_PER_MESSAGE = 100

/**
 * Unreadable means that the server or the saved copy has something this version of the app does not
 * understand. Outdated means that a newer version has changed how trips are saved here. Someone who is
 * signed out can still read and change the copy.
 */
export type TripStatus =
  'open' | 'signed-out' | 'no-access' | 'unreadable' | 'no-storage' | 'outdated'

/** Online means that nothing is pending. */
export type ConnectionStatus = 'offline' | 'syncing' | 'online'

export interface TripState {
  readonly status: TripStatus
  readonly connection: ConnectionStatus
  /** Null until the trip has arrived for the first time. */
  readonly trip: Trip | null
  /** What the user may do on the trip, as the server last said. Null until it has. */
  readonly role: Role | null
  /** Whether the last change made here could not be saved, and so is not on the trip. */
  readonly isLastChangeUnsaved: boolean
  /** Whether some operations are only in this browser. */
  readonly hasPending: boolean
  /** How many operations the copy here covers, also those that are pending. */
  readonly operationCount: number
  /** Whether others made changes that this version of the app cannot read (ADR 0024). */
  readonly isUpdateNeeded: boolean
}

interface Options {
  /** Whether no page shows the trip. */
  readonly isInBackground?: boolean
}

/**
 * Keeps one trip in step with the server, from the copy in this browser.
 *
 * Changes are saved here, then shown, then sent until the server has acknowledged them. Of the tabs
 * that have the trip open only the elected one is connected. It sends what the others save, and
 * tells them what the server says.
 */
export class TripSync {
  private readonly tripId: string
  private readonly userId: string
  private readonly isInBackground: boolean
  private readonly tabs: TripTabs
  /** Where the user and the others are on the trip. */
  readonly presence: TripPresence
  private local: LocalTrip | null = null
  private isStarted = false
  private socket: WebSocket | null = null
  // In a tab without the connection, whether the tab that has it says so.
  private isCaughtUp = false
  /** The one that this tab had. The server counts how many come back (ADR 0019). */
  private hasLostConnection = false
  private takesPresence = false
  // Those that came before the catch-up, without which they are not a complete trip.
  private early: readonly Operation[] = []
  /** The server's time at the last catch-up, and when that was by a clock that nobody can set. */
  private caughtUpAt = { serverMs: 0, elapsedMs: 0 }
  /** Whether the server has operations that this version of the app cannot read. */
  private cannotReadAll = false
  private unsavedChanges = 0
  private readonly backoff = new Backoff()
  // Set while this waits to connect again.
  private reconnecting: ReturnType<typeof setTimeout> | undefined
  // Whatever touches the copy waits for its turn here.
  private queue: Promise<void> = Promise.resolve()
  private state: TripState = {
    status: 'open',
    connection: navigator.onLine ? 'syncing' : 'offline',
    trip: null,
    role: null,
    isLastChangeUnsaved: false,
    hasPending: false,
    operationCount: 0,
    isUpdateNeeded: false,
  }
  private readonly listeners = new Set<() => void>()

  constructor(tripId: string, userId: string, { isInBackground = false }: Options = {}) {
    this.tripId = tripId
    this.userId = userId
    this.isInBackground = isInBackground
    this.presence = new TripPresence(userId, {
      tellTabs: (message) => this.tell(message),
      tellServer: (presence) => {
        const isConnected = this.isCaughtUp && this.tabs.isElected
        if (isConnected && this.takesPresence) this.socket?.send(presenceMessage(presence))
      },
    })
    this.tabs = new TripTabs(tripId, userId, isInBackground, {
      onElected: () => {
        this.presence.forgetOtherTabs()
        this.expectConnection()
        void this.withCopy(async (local) => {
          await this.refresh(local)
          this.openSocket()
        })
      },
      onDeposed: () => {
        this.closeSocket()
        this.hasLostConnection = false
        this.expectConnection()
      },
      onMessage: (message) =>
        void this.withCopy((local) => this.handleTab(readTabMessage(message), local)),
      onMayBeBehind: () => void this.withCopy(async (local) => this.sayHello(local)),
    })
  }

  readonly getState = (): TripState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** What is deleted from the trip that is shown. Null until the copy here is open. */
  deleted(): Deleted | null {
    return this.local?.deleted() ?? null
  }

  /** Stay in step, through this tab or another one. Returns a function that stops it. */
  connect(): () => void {
    this.isStarted = true
    if (this.state.status === 'signed-out') this.update({ status: 'open' })
    window.addEventListener('offline', this.onOffline)
    window.addEventListener('online', this.onOnline)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    void this.enqueue(async () => {
      if (!this.local) await this.openCopy()
      if (!this.isStarted) return
      this.tabs.join()
      if (!this.isInBackground) this.presence.enter()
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
      const { local } = this
      if (!local) return
      const { copyId, pending } = local
      try {
        await local.change(make)
      } catch (error) {
        console.error('A change could not be saved', error)
        await this.openCopy()
        this.update({ isLastChangeUnsaved: true })
        this.reopenSocket()
        // The other tabs may still use a copy that was lost.
        this.sayHello(this.local)
        return
      }
      isSaved = true
      this.update({ trip: local.trip(), isLastChangeUnsaved: false })
      // Also those of other tabs, because the server refuses anything that follows a gap.
      const unsent = without(local.pending, pending)
      this.tell({ type: 'made', copyId: local.copyId, ops: unsent })
      if (local.copyId !== copyId) this.reopenSocket()
      else this.sendIfCaughtUp(unsent)
      this.showProgress()
    })
    return isSaved
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task).catch((error: unknown) => {
      console.error('The copy in this browser cannot be used', error)
      this.stop(statusAfter(error))
    })
    return this.queue
  }

  /** Do something with the copy when it is its turn, unless this has stopped by then. */
  private withCopy(task: (local: LocalTrip) => Promise<void>): Promise<void> {
    return this.enqueue(async () => {
      if (this.local && this.isStarted) await task(this.local)
    })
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

  /**
   * Take in what other tabs saved, and send what is new. If they replaced the copy, start with the
   * new one.
   */
  private async refresh(local: LocalTrip): Promise<void> {
    const { copyId, pending } = local
    await local.refresh()
    this.update({ trip: local.trip() ?? this.state.trip })
    if (local.copyId !== copyId) this.reopenSocket()
    else this.sendIfCaughtUp(without(local.pending, pending))
  }

  private openSocket(): void {
    const { local } = this
    if (!local || !this.isStarted || !this.tabs.isElected || this.socket) return
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/sync`)
    this.socket = socket
    let askedMs = 0
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return
      askedMs = Date.now()
      this.update({ connection: 'syncing' })
      const hello = helloMessage(
        this.tripId,
        this.userId,
        local.versionVector(),
        this.hasLostConnection,
      )
      socket.send(hello)
    })
    socket.addEventListener('message', (event) => {
      const times = { askedMs, answeredMs: Date.now() }
      void this.enqueue(async () => {
        if (this.socket === socket) await this.read(event.data, times, local)
      })
    })
    socket.addEventListener('close', () => {
      if (this.socket === socket) this.reconnect()
    })
  }

  private closeSocket(): void {
    clearTimeout(this.reconnecting)
    this.reconnecting = undefined
    const { socket } = this
    this.socket = null
    this.isCaughtUp = false
    this.early = []
    socket?.close()
  }

  private reopenSocket(): void {
    if (!this.tabs.isElected) return
    this.closeSocket()
    this.openSocket()
  }

  private reconnect(delayMs = this.backoff.nextDelayMs()): void {
    if (this.isCaughtUp && !this.isInBackground) this.hasLostConnection = true
    this.closeSocket()
    this.update({ connection: 'offline' })
    this.reconnecting = setTimeout(() => this.reopenSocket(), delayMs)
  }

  /** The browser keeps the socket for a while when the network goes, but nothing gets through. */
  private readonly onOffline = (): void => {
    if (this.socket) this.reconnect()
  }

  private readonly onOnline = (): void => {
    // An attempt from before the network came back may never get an answer.
    if (this.socket?.readyState === WebSocket.CONNECTING) this.reconnect()
    this.stopWaiting()
  }

  /** A phone may have been asleep, and whoever looks at the board again wants it up to date. */
  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') this.stopWaiting()
  }

  private stopWaiting(): void {
    if (this.reconnecting === undefined) return
    this.backoff.reset()
    this.reopenSocket()
  }

  private disconnect(): void {
    this.isStarted = false
    window.removeEventListener('offline', this.onOffline)
    window.removeEventListener('online', this.onOnline)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.presence.leave()
    this.tabs.leave()
    this.closeSocket()
    // Connecting again, also after a new sign-in, is not a reconnect.
    this.hasLostConnection = false
  }

  private stop(status: TripStatus): void {
    this.disconnect()
    this.update({ status, connection: 'offline' })
  }

  private async read(data: unknown, times: AnswerTimes, local: LocalTrip): Promise<void> {
    let message
    try {
      message = readServerMessage(data)
    } catch (error) {
      console.error('Unreadable message from the server', error)
      this.stop('unreadable')
      return
    }
    await this.handle(message, times, local)
  }

  private async handle(
    message: ServerMessage,
    times: AnswerTimes,
    local: LocalTrip,
  ): Promise<void> {
    switch (message.type) {
      case 'catchup':
        await this.catchUp(message, times, local)
        break
      case 'ops':
        if (this.isCaughtUp) await this.receive({ snapshot: null, ops: message.ops }, local)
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
      case 'presence':
        this.presence.hearServer(message.people, message.left)
        // Nothing else has changed, and it comes many times a second.
        return
      case 'presence_check':
        this.presence.tellServer()
        return
      case 'ack':
        // The server stores the operations of a replica in order, so the last one covers the rest.
        await this.acknowledge(
          Object.fromEntries(message.opIds.map(({ replicaId, seq }) => [replicaId, seq])),
          local,
        )
        break
      case 'error':
        await this.handleError(message, local)
        break
      default:
        message satisfies never
    }
    this.showProgress()
    await this.compact(local)
  }

  /** Whatever the server says can leave more operations that are not pending. */
  private async compact(local: LocalTrip): Promise<void> {
    try {
      await local.compact()
    } catch (error) {
      // The copy is as complete as before, only larger.
      console.error('The copy in this browser could not be compacted', error)
    }
  }

  private async catchUp(
    {
      serverMs,
      versionVector,
      takesPresence,
      role,
      snapshot,
      ops,
    }: Extract<ServerMessage, { type: 'catchup' }>,
    times: AnswerTimes,
    local: LocalTrip,
  ): Promise<void> {
    const { socket } = this
    this.caughtUpAt = { serverMs, elapsedMs: performance.now() }
    // Before taking in what others did meanwhile, so that corrected operations do not win over it
    // only because they are corrected now.
    if (!(await this.meetServer(versionVector, readServerClock(serverMs, times), local))) return
    // The connection may have been lost meanwhile. The next one gets a catch-up of its own.
    if (this.socket !== socket) return
    this.isCaughtUp = true
    this.hasLostConnection = false
    this.backoff.noteConnected()
    this.send(local.pending)
    this.takesPresence = takesPresence
    this.presence.onConnected()
    await Promise.all([
      this.setRole(role, local),
      this.receive({ snapshot, ops: [...ops, ...this.early] }, local),
    ])
    this.early = []
  }

  private async handleTab(message: TabMessage, local: LocalTrip): Promise<void> {
    switch (message.type) {
      case 'hello':
        await this.answerHello(message, local)
        break
      case 'made': {
        const { pending } = local
        if (message.copyId !== local.copyId || !local.addPending(message.ops)) {
          await this.refresh(local)
          break
        }
        this.update({ trip: local.trip() })
        this.sendIfCaughtUp(without(local.pending, pending))
        break
      }
      case 'received':
        if (message.copyId !== local.copyId) await this.refresh(local)
        if (message.copyId !== local.copyId) {
          // It may include refused operations, from a tab that has not heard of that yet.
          this.sayHello(local)
          break
        }
        local.takeIn(message)
        this.update({ trip: local.trip() ?? this.state.trip })
        break
      case 'acknowledged':
        local.forgetPending(message.versionVector)
        break
      case 'connection': {
        // What is pending here may have been acknowledged just before this tab could hear it.
        if (message.connection === 'online' && local.pending.length > 0) await this.refresh(local)
        if (this.tabs.isElected) break
        this.isCaughtUp = message.connection === 'online'
        this.update({
          connection: this.isCaughtUp ? this.progress() : message.connection,
          role: message.role ?? this.state.role,
          isUpdateNeeded: message.isUpdateNeeded,
        })
        break
      }
      case 'replaced':
        if (message.copyId !== local.copyId) await this.refresh(local)
        if (message.isRefused) this.update({ trip: local.trip() })
        break
      case 'no-access':
        this.endAccess()
        break
      case 'presence':
        this.presence.hearTab(message)
        return
      case 'people':
        // A tab that was suspended may not know yet that it lost the connection.
        if (!this.tabs.isElected) this.presence.hearTab(message)
        return
      default:
        message satisfies never
    }
    this.showProgress()
  }

  private async answerHello(
    { copyId, versionVector }: Extract<TabMessage, { type: 'hello' }>,
    local: LocalTrip,
  ): Promise<void> {
    if (copyId !== local.copyId) await this.refresh(local)
    if (!this.tabs.isElected) return
    if (copyId !== local.copyId) {
      this.tell({ type: 'replaced', copyId: local.copyId, isRefused: false })
    }
    const missing = local.missingFrom(versionVector)
    if (missing) this.tell({ type: 'received', copyId: local.copyId, ...missing })
    this.tellConnection()
    this.presence.tellTabs({ hasConnection: true })
  }

  private sayHello(local: LocalTrip | null): void {
    if (!local) return
    const versionVector = local.versionVector()
    this.tell({ type: 'hello', copyId: local.copyId, versionVector })
    this.presence.tellTabs({ hasConnection: false })
  }

  private tellConnection(): void {
    const { connection, role, isUpdateNeeded } = this.state
    this.tell({ type: 'connection', connection, role, isUpdateNeeded })
  }

  private tell(message: TabMessage): void {
    this.tabs.post(writeTabMessage(message))
  }

  /** Until the tab that has the connection says how it is doing. */
  private expectConnection(): void {
    this.isCaughtUp = false
    if (this.state.connection === 'online') this.update({ connection: 'syncing' })
  }

  private showProgress(): void {
    if (!this.isCaughtUp) return
    const connection = this.progress()
    // Asking only once everything is sent, and from then on.
    const isUpdateNeeded =
      this.state.isUpdateNeeded || (this.cannotReadAll && connection === 'online')
    this.update({ connection, isUpdateNeeded })
  }

  private progress(): ConnectionStatus {
    const isDone = this.unsavedChanges === 0 && this.local?.pending.length === 0
    return isDone ? 'online' : 'syncing'
  }

  private async receive(received: Received, local: LocalTrip): Promise<void> {
    if (!received.snapshot && received.ops.length === 0) return
    const saving = local.receive(received)
    this.update({ trip: local.trip() })
    try {
      if (!(await saving)) {
        // Another trip or another tab replaced it. The new one catches up, and is saved again.
        await this.refresh(local)
        return
      }
    } catch (error) {
      // They are shown, and will be missing from the copy until the next catch-up.
      console.error('Operations from the server could not be saved', error)
    }
    this.tell({ type: 'received', copyId: local.copyId, ...received })
  }

  /** Returns false if this catch-up cannot be used, and another one is on its way. */
  private async meetServer(
    stored: VersionVector,
    clock: ServerClock,
    local: LocalTrip,
  ): Promise<boolean> {
    const { copyId } = local
    let outcome
    try {
      outcome = await local.meetServer(stored, clock)
    } catch (error) {
      if (local.pending.length > 0) throw error
      // Someone who only reads can go on, also when the storage is full.
      console.error("The server's time could not be saved", error)
    }
    if (outcome === 'replaced') await this.refresh(local)
    if (outcome === 'late') this.reconnect(this.backoff.correctionDelayMs())
    if (outcome === 'replaced' || outcome === 'late') return false
    // An acknowledgement may have been lost with the last connection.
    this.tell({ type: 'acknowledged', versionVector: stored })
    if (local.copyId !== copyId) {
      this.update({ trip: local.trip() })
      this.tell({ type: 'replaced', copyId: local.copyId, isRefused: false })
    }
    return true
  }

  private async acknowledge(stored: VersionVector, local: LocalTrip): Promise<void> {
    await local.acknowledge(stored)
    this.tell({ type: 'acknowledged', versionVector: stored })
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
    { code, message, isTripFull }: Extract<ServerMessage, { type: 'error' }>,
    local: LocalTrip,
  ): Promise<void> {
    switch (code) {
      case 'signed_out':
        // The tabs still tell each other what changes in the copy.
        this.closeSocket()
        this.update({ status: 'signed-out', connection: 'offline' })
        break
      case 'no_access':
        await local.delete()
        this.tell({ type: 'no-access' })
        this.endAccess()
        break
      case 'rejected':
      case 'refused':
        console.warn('Pending operations were not accepted', this.tripId, message)
        // Drop what the server did not accept (ADR 0004).
        this.closeSocket()
        await local.startAgain({ isFaulty: code === 'refused', isTripFull })
        this.tell({ type: 'replaced', copyId: local.copyId, isRefused: true })
        this.update({ connection: 'syncing', trip: local.trip() })
        this.openSocket()
        break
      case 'update_needed':
        // It still takes what is made here, but sends nothing any more.
        this.cannotReadAll = true
        break
      default:
        console.error('The server ended the connection', code, message)
        this.stop('unreadable')
    }
  }

  /** The saved copy is deleted, so what this tab still has must not be used either. */
  private endAccess(): void {
    this.stop('no-access')
    this.local = null
    this.update({ trip: null, role: null })
  }

  private sendIfCaughtUp(operations: readonly Operation[]): void {
    if (this.isCaughtUp && this.tabs.isElected) this.send(operations)
  }

  private send(operations: readonly Operation[]): void {
    const { serverMs, elapsedMs } = this.caughtUpAt
    const nowMs = serverMs + performance.now() - elapsedMs
    if (operations.some((operation) => isTooFarAhead(operation, nowMs))) {
      // Someone set the clock here since the catch-up. The next one corrects them.
      this.reconnect(this.backoff.correctionDelayMs())
      return
    }
    for (const batch of inBatches(operations)) this.socket?.send(opsMessage(batch))
  }

  private update(change: Partial<TripState>): void {
    const { connection, role, isUpdateNeeded } = this.state
    const hasPending = (this.local?.pending.length ?? 0) > 0
    const operationCount = this.local?.operationCount() ?? 0
    this.state = { ...this.state, ...change, hasPending, operationCount }
    if (this.state.connection === 'offline') this.presence.forgetPeople()
    for (const listener of this.listeners) listener()
    const isNews =
      connection !== this.state.connection ||
      role !== this.state.role ||
      isUpdateNeeded !== this.state.isUpdateNeeded
    if (isNews && this.tabs.isElected) this.tellConnection()
  }
}

/** Those that are only in the first list. */
function without(operations: readonly Operation[], others: readonly Operation[]): Operation[] {
  const known = new Set(others.map(({ id }) => idKey(id)))
  return operations.filter(({ id }) => !known.has(idKey(id)))
}

/** Whether there are pending operations that cannot be sent now, but later. */
export const hasUnsent = ({ status, connection, hasPending }: TripState): boolean =>
  hasPending && connection === 'offline' && (status === 'open' || status === 'signed-out')

function statusAfter(error: unknown): TripStatus {
  if (error instanceof InvalidOperationError) return 'unreadable'
  return error instanceof DOMException && error.name === 'VersionError' ? 'outdated' : 'no-storage'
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
