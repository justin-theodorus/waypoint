import {
  type Deleted,
  idKey,
  isTooFarAhead,
  type Operation,
  operationFromJson,
  operationToJson,
  Replica,
  type ServerClock,
  type Snapshot,
  snapshotFromJson,
  snapshotToJson,
  type Trip,
} from '@waypoint/core'
import type { Role } from '@/api'
import { describeChanges } from '@/not-accepted/describeChanges'
import { noteNotAccepted, tellNotAccepted } from '@/not-accepted/notAccepted'
import {
  CURRENT,
  keysUnder,
  newRandomId,
  type OperationKey,
  type SavedClock,
  type SavedReplica,
  transact,
  type Transaction,
} from '@/offline/database'
import { dropTrip, goOnAfterChange, tellTripGone } from '@/offline/savedUser'

/** As many as the server waits for before it builds a snapshot (ADR 0016). */
const OPERATIONS_BEFORE_COMPACTION = 500

export type VersionVector = Readonly<Record<string, number>>

interface Loaded {
  readonly replicaId: string
  readonly copyId: string
  readonly replica: Replica
  /** What the replica started from, if anything. */
  readonly snapshot: Snapshot | null
  readonly pending: readonly Operation[]
}

/** Operations, after the snapshot if there is one. */
export interface Received {
  readonly snapshot: Snapshot | null
  readonly ops: readonly Operation[]
}

/**
 * One user's copy of one trip, kept in this browser with the operations that are still pending.
 *
 * Other tabs may use the same copy, so each change starts by reading what they saved. The replica
 * also belongs to the user's other trips. It is retired when its storage is lost, when its user
 * signs out, when someone else signs in and when one of its operations is rejected (ADR 0013).
 *
 * If a change or a new start fails, this no longer matches what is saved. Open the trip again.
 */
export class LocalTrip {
  private readonly tripId: string
  private readonly userId: string
  /** The user's role when this was opened, or null if the server has not said it yet. */
  readonly savedRole: Role | null
  private loaded: Loaded
  /** How many operations that are not pending the last compaction had to leave. */
  private leftCount = 0

  private constructor(tripId: string, userId: string, savedRole: Role | null, loaded: Loaded) {
    this.tripId = tripId
    this.userId = userId
    this.savedRole = savedRole
    this.loaded = loaded
  }

  static async open(tripId: string, userId: string): Promise<LocalTrip> {
    return transact('strict', async (transaction) => {
      const role = await transaction.objectStore('roles').get([userId, tripId])
      const loaded = await load(transaction, tripId, userId)
      return new LocalTrip(tripId, userId, role ?? null, loaded)
    })
  }

  /**
   * Another one means that this tab must not go on with what it has: the copy belongs to a new
   * replica, or its pending operations got new timestamps.
   */
  get copyId(): string {
    return this.loaded.copyId
  }

  /** The operations that the server has not acknowledged, each after those it depends on. */
  get pending(): readonly Operation[] {
    return this.loaded.pending
  }

  /** Null until the trip has arrived for the first time. */
  trip(): Trip | null {
    const { replica } = this.loaded
    return Object.keys(replica.versionVector()).length === 0 ? null : replica.trip()
  }

  deleted(): Deleted {
    return this.loaded.replica.deleted()
  }

  versionVector(): Record<string, number> {
    return this.loaded.replica.versionVector()
  }

  /** Sequence numbers have no gaps, so the last one of each replica is how many it made. */
  operationCount(): number {
    return Object.values(this.versionVector()).reduce((count, seq) => count + seq, 0)
  }

  /** What a tab with this version vector does not have, or null if it has everything. */
  missingFrom(vector: VersionVector): Received | null {
    const { replica, snapshot } = this.loaded
    if (covers(vector, replica.versionVector())) return null
    return snapshot && !covers(vector, snapshot.versionVector)
      ? { snapshot, ops: replica.missingFrom(snapshot.versionVector) }
      : { snapshot: null, ops: replica.missingFrom(vector) }
  }

  /**
   * Make a change and save it, or throw and save nothing of it.
   *
   * If the replica was retired meanwhile, a new one makes the change. It starts from what is saved,
   * which may lack operations that only this tab has received, so catch up again.
   */
  async change(make: (replica: Replica, nowMs: number) => void): Promise<void> {
    this.loaded = await transact('strict', async (transaction) => {
      const current = await this.readOtherTabs(transaction)
      const { replica } = current
      if ((await this.countUnseen(transaction, current)) > 0) {
        throw new Error('an earlier change waits for a missing operation')
      }
      const before = replica.versionVector()
      // Without this, a change to something that is not there could look like it was made.
      if (Object.keys(before).length === 0) throw new Error('the copy of the trip was lost')
      make(replica, await readTime(transaction, this.tripId))
      const made = replica.missingFrom(before)
      await Promise.all(
        made.flatMap((operation) => {
          const key = this.keyOf(operation)
          const value = operationToJson(operation)
          // Unlike put, add fails if the key is taken.
          return [
            transaction.objectStore('operations').add(value, key),
            transaction.objectStore('pending').add(value, key),
          ]
        }),
      )
      if (made.length > 0) await goOnAfterChange(transaction)
      return { ...current, pending: [...current.pending, ...made] }
    })
  }

  /** Take in what other tabs saved, also if this one was never told. */
  async refresh(): Promise<void> {
    this.loaded = await transact('relaxed', async (transaction) => {
      if (!(await this.isCurrent(transaction))) return load(transaction, this.tripId, this.userId)
      const saved = keysUnder([this.userId, this.tripId])
      const keys = await transaction.objectStore('operations').getAllKeys(saved)
      const vector = this.versionVector()
      const snapshot = await readSnapshot(transaction, this.tripId, this.userId)
      if (
        keys.some(([, , replicaId, seq]) => seq > (vector[replicaId] ?? 0)) ||
        (snapshot && !covers(vector, snapshot.versionVector))
      ) {
        return this.readAll(transaction)
      }
      const pending = await readPending(transaction, this.tripId, this.userId)
      return { ...this.loaded, pending }
    })
  }

  /**
   * Take in pending operations that another tab has made and saved.
   *
   * Returns false if earlier ones are missing here. Refresh then.
   */
  addPending(operations: readonly Operation[]): boolean {
    const before = this.versionVector()
    const unseen = operations.filter(({ id }) => id.seq > (before[id.replicaId] ?? 0))
    this.loaded.replica.receive(unseen)
    const after = this.versionVector()
    if (unseen.some(({ id }) => id.seq > (after[id.replicaId] ?? 0))) return false
    this.loaded = { ...this.loaded, pending: [...this.pending, ...unseen] }
    return true
  }

  /** Take in what the server sent, without saving it. */
  takeIn({ snapshot, ops }: Received): void {
    if (snapshot) this.loaded = startFrom(snapshot, this.loaded, this.userId)
    this.loaded.replica.receive(ops)
  }

  /**
   * Take in what the server sent and save it. It is here at once, also if saving it fails.
   *
   * Returns false if another tab replaced the copy meanwhile, so that nothing was saved. Refresh
   * then.
   */
  async receive(received: Received): Promise<boolean> {
    this.takeIn(received)
    const { snapshot, ops } = received
    return transact('relaxed', async (transaction) => {
      // Another tab may have emptied it, and these alone are not the whole trip.
      if (!(await this.isCurrent(transaction))) return false
      if (snapshot) await this.saveSnapshot(transaction, snapshot)
      const store = transaction.objectStore('operations')
      await Promise.all(
        ops.map((operation) => store.put(operationToJson(operation), this.keyOf(operation))),
      )
      return true
    })
  }

  /**
   * Replace what is saved by a snapshot of it, once there are many operations that are not pending.
   *
   * It is made from what is saved and not from what this tab has, because another tab may have
   * saved more (ADR 0025).
   */
  async compact(): Promise<void> {
    await transact('relaxed', async (transaction) => {
      if (!(await this.isCurrent(transaction))) return
      const trip = keysUnder([this.userId, this.tripId])
      const store = transaction.objectStore('operations')
      const [count, pendingKeys] = await Promise.all([
        store.count(trip),
        transaction.objectStore('pending').getAllKeys(trip),
      ])
      const newCount = count - pendingKeys.length - this.leftCount
      if (newCount < OPERATIONS_BEFORE_COMPACTION) return
      const snapshot = await readSnapshot(transaction, this.tripId, this.userId)
      const operations = await readOperations(store, this.tripId, this.userId)
      const pendingIds = new Set(
        pendingKeys.map(([, , replicaId, seq]) => idKey({ replicaId, seq })),
      )
      const accepted = new Replica(this.loaded.replicaId, this.userId, snapshot ?? undefined)
      accepted.receive(operations.filter(({ id }) => !pendingIds.has(idKey(id))))
      await this.replaceBySnapshot(transaction, accepted.snapshot())
      // Held ones stay, so it would otherwise start again at the next message.
      this.leftCount = (await store.count(trip)) - pendingKeys.length
    })
  }

  /** Keep the role for when the trip is opened without a connection. */
  async saveRole(role: Role): Promise<void> {
    await transact('relaxed', async (transaction) => {
      if (!(await this.isCurrent(transaction))) return
      await transaction.objectStore('roles').put(role, [this.userId, this.tripId])
    })
  }

  /**
   * Learn from a catch-up what the server has stored and what time it is there, before anything is
   * sent. Pending operations that it would refuse as too far ahead get new timestamps. None of them
   * was sent before, because an operation is sent only once it is no longer too far ahead
   * (ADR 0023).
   *
   * If nothing was done, it returns why. After "replaced" by another tab, refresh. After "late",
   * connect again: this answer is older than another tab's, which may have sent operations since.
   */
  async meetServer(
    stored: VersionVector,
    clock: ServerClock,
  ): Promise<'met' | 'replaced' | 'late'> {
    const loaded = await transact('strict', async (transaction) => {
      const saved = await readSavedReplica(transaction)
      if (!saved || copyIdOf(saved, this.tripId) !== this.copyId) return 'replaced'
      const last = clockOf(saved, this.tripId)
      const isLate = clock.serverMs < last.serverMs
      // Also what other tabs saved and have not told yet.
      const pending = await readPending(transaction, this.tripId, this.userId)
      const needsRestamp = pending.some(
        (each) => !isStored(each, stored) && isTooFarAhead(each, clock.serverMs),
      )
      if (needsRestamp && isLate) return 'late'
      const store = transaction.objectStore('pending')
      await Promise.all(
        pending
          .filter((operation) => isStored(operation, stored))
          .map((operation) => store.delete(this.keyOf(operation))),
      )
      if (!isLate) {
        const restampCount = last.restampCount + (needsRestamp ? 1 : 0)
        const leadMs = Math.max(0, clock.leadMs)
        const met = { serverMs: clock.serverMs, leadMs, restampCount }
        await saveClock(transaction, saved, this.tripId, met)
      }
      // What was taken off already must not be taken off again.
      if (needsRestamp) {
        return this.restamp(transaction, { ...clock, leadMs: clock.leadMs - last.leadMs })
      }
      return { ...this.loaded, pending: this.pending.filter((each) => !isStored(each, stored)) }
    })
    if (typeof loaded === 'string') return loaded
    this.loaded = loaded
    return 'met'
  }

  private async restamp(transaction: Transaction, clock: ServerClock): Promise<Loaded> {
    const all = await this.readAll(transaction)
    const replica = withoutPending(all, this.userId)
    const pending = replica.restamp(all.pending, clock)
    await Promise.all(
      pending.flatMap((operation) => {
        const key = this.keyOf(operation)
        const value = operationToJson(operation)
        return [
          transaction.objectStore('operations').put(value, key),
          transaction.objectStore('pending').put(value, key),
        ]
      }),
    )
    const saved = await claimReplica(transaction, this.userId)
    return { ...all, copyId: copyIdOf(saved, this.tripId), replica, pending }
  }

  /** Note what the server has stored, as the last sequence number of each replica. */
  async acknowledge(stored: VersionVector): Promise<void> {
    const acknowledged = this.pending.filter((operation) => isStored(operation, stored))
    const replicaIds = new Set(acknowledged.map(({ id }) => id.replicaId))
    if (replicaIds.size === 0) return
    await transact('relaxed', async (transaction) => {
      const store = transaction.objectStore('pending')
      await Promise.all(
        [...replicaIds].map((id) => store.delete(this.keysOf(id, 1, stored[id] ?? 0))),
      )
    })
    this.forgetPending(stored)
  }

  /** The same as acknowledge, after another tab has saved it. */
  forgetPending(stored: VersionVector): void {
    const pending = this.pending.filter((operation) => !isStored(operation, stored))
    this.loaded = { ...this.loaded, pending }
  }

  /**
   * Drop what is pending, because the server did not accept it, and carry on as a new replica.
   *
   * What was accepted stays, unless the replica was faulty. Then the rest may be wrong too.
   */
  async startAgain({
    isFaulty,
    isTripFull,
  }: {
    isFaulty: boolean
    isTripFull: boolean
  }): Promise<void> {
    this.loaded = await transact('strict', async (transaction) => {
      // Otherwise another tab has done so already, and may have made new changes since.
      if (await this.isCurrent(transaction)) {
        const pending = await this.retire(transaction, { isTripFull })
        if (isFaulty) await this.empty(transaction)
        else await this.dropPending(transaction, pending)
      }
      return load(transaction, this.tripId, this.userId)
    })
    tellNotAccepted()
  }

  /** Delete everything that is saved of the trip. Do not use this copy afterwards. */
  async delete(): Promise<void> {
    await transact('strict', async (transaction) => {
      await this.retire(transaction, { isTripFull: false })
      await this.empty(transaction)
      await transaction.objectStore('roles').delete([this.userId, this.tripId])
      await transaction.objectStore('memberNames').delete([this.userId, this.tripId])
      await dropTrip(transaction, this.userId, this.tripId)
    })
    tellNotAccepted()
    tellTripGone(this.userId, this.tripId)
  }

  /** Retire the replica, and note what was pending for the user to read. Returns that. */
  private async retire(
    transaction: Transaction,
    { isTripFull }: { isTripFull: boolean },
  ): Promise<readonly Operation[]> {
    // Also what other tabs saved and have not told yet.
    const all = await this.readAll(transaction)
    if (all.pending.length > 0) {
      const accepted = withoutPending(all, this.userId)
      const changes = describeChanges(all.pending, { accepted, all: all.replica })
      await noteNotAccepted(transaction, this.userId, {
        tripId: this.tripId,
        tripName: accepted.trip().name ?? all.replica.trip().name,
        changes: isTripFull ? changes.map((each) => ({ ...each, isTripFull })) : changes,
      })
    }
    // Other tabs may still have the trip, and must not save it again.
    if (Object.keys(all.replica.versionVector()).length > 0) {
      await transaction.objectStore('replica').delete(CURRENT)
    }
    return all.pending
  }

  private async dropPending(
    transaction: Transaction,
    pending: readonly Operation[],
  ): Promise<void> {
    await Promise.all(
      pending.flatMap((operation) => {
        const key = this.keyOf(operation)
        return [
          transaction.objectStore('operations').delete(key),
          transaction.objectStore('pending').delete(key),
        ]
      }),
    )
  }

  private async empty(transaction: Transaction): Promise<void> {
    const trip = keysUnder([this.userId, this.tripId])
    await Promise.all([
      transaction.objectStore('snapshots').delete([this.userId, this.tripId]),
      transaction.objectStore('operations').delete(trip),
      transaction.objectStore('pending').delete(trip),
    ])
  }

  /** What is here and in other tabs, so that the next sequence number is not used yet. */
  private async readOtherTabs(transaction: Transaction): Promise<Loaded> {
    if (!(await this.isCurrent(transaction))) return load(transaction, this.tripId, this.userId)
    if ((await this.countUnseen(transaction, this.loaded)) === 0) return this.loaded
    // All of them, because those operations may depend on others that are only in the other tab.
    return this.readAll(transaction)
  }

  /** What is here, with everything that is saved. */
  private async readAll(transaction: Transaction): Promise<Loaded> {
    const snapshot = await readSnapshot(transaction, this.tripId, this.userId)
    const loaded = snapshot ? startFrom(snapshot, this.loaded, this.userId) : this.loaded
    const store = transaction.objectStore('operations')
    loaded.replica.receive(await readOperations(store, this.tripId, this.userId))
    return { ...loaded, pending: await readPending(transaction, this.tripId, this.userId) }
  }

  /** How many saved operations of this replica do not show here. */
  private countUnseen(transaction: Transaction, { replicaId, replica }: Loaded): Promise<number> {
    const lastSeq = replica.versionVector()[replicaId] ?? 0
    const unseen = this.keysOf(replicaId, lastSeq + 1, Number.MAX_SAFE_INTEGER)
    return transaction.objectStore('operations').count(unseen)
  }

  private async saveSnapshot(transaction: Transaction, snapshot: Snapshot): Promise<void> {
    const saved = await readSnapshot(transaction, this.tripId, this.userId)
    // Another tab may have a newer one, and saved only the operations after that.
    if (saved && covers(saved.versionVector, snapshot.versionVector)) return
    await this.replaceBySnapshot(transaction, combine(saved, snapshot))
  }

  /**
   * Save a snapshot that covers at least as much as the saved one, and delete the operations that it
   * covers.
   *
   * The last one of each replica stays if it is here. By its key alone other tabs see which sequence
   * number of their own is the next.
   */
  private async replaceBySnapshot(transaction: Transaction, snapshot: Snapshot): Promise<void> {
    const store = transaction.objectStore('operations')
    await Promise.all([
      transaction
        .objectStore('snapshots')
        .put(snapshotToJson(snapshot), [this.userId, this.tripId]),
      ...Object.entries(snapshot.versionVector)
        .filter(([, seq]) => seq > 1)
        .map(([replicaId, seq]) => store.delete(this.keysOf(replicaId, 1, seq - 1))),
    ])
  }

  private async isCurrent(transaction: Transaction): Promise<boolean> {
    const saved = await readSavedReplica(transaction)
    return saved !== undefined && copyIdOf(saved, this.tripId) === this.copyId
  }

  private keyOf({ id }: Operation): OperationKey {
    return [this.userId, this.tripId, id.replicaId, id.seq]
  }

  private keysOf(replicaId: string, first: number, last: number): IDBKeyRange {
    const key = [this.userId, this.tripId, replicaId]
    return IDBKeyRange.bound([...key, first], [...key, last])
  }
}

/** The user's trips that have a copy here. The role is saved with every catch-up. */
export async function findSavedTrips(userId: string): Promise<string[]> {
  return transact('relaxed', async (transaction) => {
    const keys = await transaction.objectStore('roles').getAllKeys(keysUnder([userId]))
    return keys.map(([, tripId]) => tripId)
  })
}

/** Start using this browser as this user, and find their trips that have pending operations. */
export async function startAsUser(userId: string): Promise<string[]> {
  return transact('strict', async (transaction) => {
    // Now and not only once they open a trip, because anyone else's replica is retired.
    await claimReplica(transaction, userId)
    const keys = await transaction.objectStore('pending').getAllKeys(keysUnder([userId]))
    return [...new Set(keys.map(([, tripId]) => tripId))]
  })
}

async function load(transaction: Transaction, tripId: string, userId: string): Promise<Loaded> {
  const saved = await claimReplica(transaction, userId)
  const snapshot = await readSnapshot(transaction, tripId, userId)
  const replica = new Replica(saved.id, userId, snapshot ?? undefined)
  replica.receive(await readOperations(transaction.objectStore('operations'), tripId, userId))
  return {
    replicaId: saved.id,
    copyId: copyIdOf(saved, tripId),
    replica,
    snapshot,
    pending: await readPending(transaction, tripId, userId),
  }
}

/** The same replica with a snapshot, and with everything it already had. */
function startFrom(snapshot: Snapshot, loaded: Loaded, userId: string): Loaded {
  const { replicaId, replica, pending } = loaded
  if (covers(replica.versionVector(), snapshot.versionVector)) return loaded
  const start = combine(loaded.snapshot, snapshot)
  const started = new Replica(replicaId, userId, start)
  started.receive(replica.missingFrom(start.versionVector))
  // Also those that were held until now.
  started.receive(pending)
  return { ...loaded, replica: started, snapshot: start }
}

/** One of them may cover operations that the other lacks, and the browser has them nowhere else. */
function combine(saved: Snapshot | null, snapshot: Snapshot): Snapshot {
  if (!saved || covers(snapshot.versionVector, saved.versionVector)) return snapshot
  return Replica.combineSnapshots(saved, snapshot)
}

/** The trip as the group has it, as far as this browser knows. */
function withoutPending({ replicaId, replica, snapshot, pending }: Loaded, userId: string) {
  const accepted = new Replica(replicaId, userId, snapshot ?? undefined)
  const pendingIds = new Set(pending.map(({ id }) => idKey(id)))
  accepted.receive(
    replica
      .missingFrom(snapshot?.versionVector ?? {})
      .filter(({ id }) => !pendingIds.has(idKey(id))),
  )
  return accepted
}

const isStored = ({ id }: Operation, stored: VersionVector) => id.seq <= (stored[id.replicaId] ?? 0)

function covers(vector: VersionVector, other: VersionVector): boolean {
  return Object.entries(other).every(([replicaId, seq]) => seq <= (vector[replicaId] ?? 0))
}

async function readSnapshot(
  transaction: Transaction,
  tripId: string,
  userId: string,
): Promise<Snapshot | null> {
  const saved = await transaction.objectStore('snapshots').get([userId, tripId])
  return saved === undefined ? null : snapshotFromJson(saved)
}

const readSavedReplica = (transaction: Transaction): Promise<SavedReplica | undefined> =>
  transaction.objectStore('replica').get(CURRENT)

const clockOf = ({ clocks }: SavedReplica, tripId: string): SavedClock =>
  clocks?.[tripId] ?? { serverMs: 0, leadMs: 0, restampCount: 0 }

const copyIdOf = (saved: SavedReplica, tripId: string): string =>
  `${saved.id} ${clockOf(saved, tripId).restampCount}`

/** This browser's replica, which is a new one unless the user had it last. */
async function claimReplica(transaction: Transaction, userId: string): Promise<SavedReplica> {
  const saved = await readSavedReplica(transaction)
  if (saved?.userId === userId) return saved
  const claimed = { id: newRandomId(), userId }
  await transaction.objectStore('replica').put(claimed, CURRENT)
  return claimed
}

async function saveClock(
  transaction: Transaction,
  saved: SavedReplica,
  tripId: string,
  clock: SavedClock,
): Promise<void> {
  const clocks = { ...saved.clocks, [tripId]: clock }
  await transaction.objectStore('replica').put({ ...saved, clocks }, CURRENT)
}

/** The time for a change to a trip, by the clock here without how far that was ahead. */
async function readTime(transaction: Transaction, tripId: string): Promise<number> {
  const nowMs = Date.now()
  const saved = await readSavedReplica(transaction)
  if (!saved) return nowMs
  const clock = clockOf(saved, tripId)
  if (clock.leadMs > 0 && nowMs < clock.serverMs + clock.leadMs) {
    // It was set back since the last catch-up, so it is probably right now.
    await saveClock(transaction, saved, tripId, { ...clock, leadMs: 0 })
    return nowMs
  }
  return nowMs - clock.leadMs
}

/** The pending operations by time. A retired replica may have some, and later ones need those. */
async function readPending(
  transaction: Transaction,
  tripId: string,
  userId: string,
): Promise<Operation[]> {
  const operations = await readOperations(transaction.objectStore('pending'), tripId, userId)
  return operations.toSorted(
    ({ timestamp: a }, { timestamp: b }) => a.wallMs - b.wallMs || a.counter - b.counter,
  )
}

async function readOperations(
  store: { getAll(range: IDBKeyRange): Promise<unknown[]> },
  tripId: string,
  userId: string,
): Promise<Operation[]> {
  return (await store.getAll(keysUnder([userId, tripId]))).map(operationFromJson)
}
