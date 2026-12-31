import {
  type Operation,
  operationFromJson,
  operationToJson,
  Replica,
  type Snapshot,
  snapshotFromJson,
  snapshotToJson,
  type Trip,
} from '@waypoint/core'
import type { Role } from '@/api'
import { type OperationKey, transact, type Transaction } from '@/offline/database'

const REPLICA_ID_BYTES = 16
const CURRENT = 'current'

export type VersionVector = Readonly<Record<string, number>>

interface Loaded {
  readonly replicaId: string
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
 * also belongs to the user's other trips. It is retired when its storage is lost, when someone else
 * signs in and when one of its operations is rejected (ADR 0013).
 *
 * If a change or a new start fails, this no longer matches what is saved. Open the trip again.
 */
export class LocalTrip {
  private readonly tripId: string
  private readonly userId: string
  /** The user's role when this was opened, or null if the server has not said it yet. */
  readonly savedRole: Role | null
  private loaded: Loaded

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

  get replicaId(): string {
    return this.loaded.replicaId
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

  versionVector(): Record<string, number> {
    return this.loaded.replica.versionVector()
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
      make(replica, Date.now())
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
      if (keys.some(([, , replicaId, seq]) => seq > (vector[replicaId] ?? 0))) {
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

  /** Take in what the server sent and save it. It is here at once, also if saving it fails. */
  async receive(received: Received): Promise<void> {
    this.takeIn(received)
    const { snapshot, ops } = received
    await transact('relaxed', async (transaction) => {
      // Another tab may have emptied the saved copy, and these alone are not the whole trip.
      if (!(await this.isCurrent(transaction))) return
      if (snapshot) await this.saveSnapshot(transaction, snapshot)
      const store = transaction.objectStore('operations')
      await Promise.all(
        ops.map((operation) => store.put(operationToJson(operation), this.keyOf(operation))),
      )
    })
  }

  /** Keep the role for when the trip is opened without a connection. */
  async saveRole(role: Role): Promise<void> {
    await transact('relaxed', (transaction) =>
      transaction.objectStore('roles').put(role, [this.userId, this.tripId]),
    )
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

  /** Never use this replica's ID again, but keep what it left pending on this trip. */
  async retire(): Promise<void> {
    // Otherwise an earlier replica made those, and is retired already.
    if (!this.pending.some(({ id }) => id.replicaId === this.replicaId)) return
    this.loaded = await transact('strict', async (transaction) => {
      if (await this.isCurrent(transaction))
        await transaction.objectStore('replica').delete(CURRENT)
      return load(transaction, this.tripId, this.userId)
    })
  }

  /** Drop the saved copy with its pending operations, and never use this replica's ID again. */
  async startAgain(): Promise<void> {
    this.loaded = await transact('strict', async (transaction) => {
      // Otherwise another tab has done so already, and may have made new changes since.
      if (await this.isCurrent(transaction)) {
        const trip = keysUnder([this.userId, this.tripId])
        await Promise.all([
          transaction.objectStore('replica').delete(CURRENT),
          transaction.objectStore('snapshots').delete([this.userId, this.tripId]),
          transaction.objectStore('operations').delete(trip),
          transaction.objectStore('pending').delete(trip),
        ])
      }
      return load(transaction, this.tripId, this.userId)
    })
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

  /** Operations that it covers stay, because other tabs find the last sequence number in them. */
  private async saveSnapshot(transaction: Transaction, snapshot: Snapshot): Promise<void> {
    const saved = await readSnapshot(transaction, this.tripId, this.userId)
    // Another tab may have a newer one, and saved only the operations after that.
    if (saved && covers(saved.versionVector, snapshot.versionVector)) return
    await transaction
      .objectStore('snapshots')
      .put(snapshotToJson(snapshot), [this.userId, this.tripId])
  }

  private async isCurrent(transaction: Transaction): Promise<boolean> {
    const saved = await transaction.objectStore('replica').get(CURRENT)
    return saved?.id === this.loaded.replicaId
  }

  private keyOf({ id }: Operation): OperationKey {
    return [this.userId, this.tripId, id.replicaId, id.seq]
  }

  private keysOf(replicaId: string, first: number, last: number): IDBKeyRange {
    const key = [this.userId, this.tripId, replicaId]
    return IDBKeyRange.bound([...key, first], [...key, last])
  }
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
  const replicaId = await claimReplica(transaction, userId)
  const snapshot = await readSnapshot(transaction, tripId, userId)
  const replica = new Replica(replicaId, userId, snapshot ?? undefined)
  replica.receive(await readOperations(transaction.objectStore('operations'), tripId, userId))
  return { replicaId, replica, snapshot, pending: await readPending(transaction, tripId, userId) }
}

/** The same replica with a snapshot, and with everything it already had. */
function startFrom(snapshot: Snapshot, loaded: Loaded, userId: string): Loaded {
  const { replicaId, replica, pending } = loaded
  if (covers(replica.versionVector(), snapshot.versionVector)) return loaded
  const started = new Replica(replicaId, userId, snapshot)
  started.receive(replica.missingFrom(snapshot.versionVector))
  // Also those that were held until now.
  started.receive(pending)
  return { replicaId, replica: started, snapshot, pending }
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

/** The ID of this browser's replica, which is a new one unless the user had it last. */
async function claimReplica(transaction: Transaction, userId: string): Promise<string> {
  const store = transaction.objectStore('replica')
  const saved = await store.get(CURRENT)
  if (saved?.userId === userId) return saved.id
  const id = newReplicaId()
  await store.put({ id, userId }, CURRENT)
  return id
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

/** Every key that starts with these parts. An array sorts after any text or number. */
function keysUnder(start: string[]): IDBKeyRange {
  return IDBKeyRange.bound(start, [...start, []])
}

function newReplicaId(): string {
  // Not crypto.randomUUID, which browsers offer only over HTTPS and on localhost.
  const bytes = crypto.getRandomValues(new Uint8Array(REPLICA_ID_BYTES))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
