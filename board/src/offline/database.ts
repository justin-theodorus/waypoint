import { type DBSchema, deleteDB, type IDBPDatabase, type IDBPTransaction, openDB } from 'idb'
import type { MemberName, Role, Trip, User } from '@/api'
import type { DescribedChange } from '@/not-accepted/describeChanges'

const NAME = 'waypoint'
const BENCHMARK_NAME = 'waypoint-benchmark'
const RANDOM_ID_BYTES = 16
const VERSION = 7
/** For the stores with one value. */
export const CURRENT = 'current'
const STORES = [
  'replica',
  'operations',
  'pending',
  'roles',
  'snapshots',
  'user',
  'trips',
  'notAccepted',
  'memberNames',
  'signOut',
] as const

/** The user, the trip, the replica and the sequence number, so that a key range covers a trip. */
export type OperationKey = [userId: string, tripId: string, replicaId: string, seq: number]

/** What the server did not accept of a trip, oldest first. It is in words, because the trip may be gone. */
export interface NotAccepted {
  readonly tripId: string
  readonly tripName: string | null
  readonly changes: readonly NotAcceptedChange[]
}

export interface NotAcceptedChange extends DescribedChange {
  /** Whether it came when the trip was full. Otherwise its author could not change the trip. */
  readonly isTripFull?: boolean
}

type TripKey = [userId: string, tripId: string]

export interface SavedReplica {
  readonly id: string
  readonly userId: string
  /** By trip, because the operations of each are corrected at its own catch-up (ADR 0023). */
  readonly clocks?: Readonly<Record<string, SavedClock>>
}

export interface SavedClock {
  /** The server's time at the last catch-up. */
  readonly serverMs: number
  /** How much is taken off the clock here for new changes. Zero if it was slow. */
  readonly leadMs: number
  /** How often pending operations got new timestamps. */
  readonly restampCount: number
}

export interface SavedUser extends User {
  /** They want to sign out, which has not finished yet. */
  readonly isSigningOut?: boolean
}

/** Everything Waypoint keeps in this browser profile. Operations are JSON, as they are sent. */
interface Schema extends DBSchema {
  /** The one replica here, under CURRENT. It belongs to whoever signed in last. */
  replica: { key: string; value: SavedReplica }
  /**
   * With the snapshot, the full copy of each trip. Pending operations are included. The last one
   * made in this browser is always here, also if the snapshot covers it.
   */
  operations: { key: OperationKey; value: unknown }
  pending: { key: OperationKey; value: unknown }
  /** What the user may do on each trip, as the server last said. */
  roles: { key: TripKey; value: Role }
  /** Where the copy of a trip starts from, once it is long. Since version 3. */
  snapshots: { key: TripKey; value: unknown }
  /** Whoever signed in last, under CURRENT, to open the app without a network. Since version 4. */
  user: { key: string; value: SavedUser }
  /** The list of trips of each user, as the server last gave it. Since version 4. */
  trips: { key: string; value: readonly Trip[] }
  /** Kept until the user discards it, also when the trip is not. Since version 5. */
  notAccepted: { key: TripKey; value: NotAccepted }
  /** Who was on each trip, as the server last said. Since version 6. */
  memberNames: { key: TripKey; value: readonly MemberName[] }
  /** A random text, under CURRENT, that is a new one after each sign-out. Since version 7. */
  signOut: { key: string; value: string }
}

export type Transaction = IDBPTransaction<Schema, (typeof STORES)[number][], 'readwrite'>

/** A user has signed out since this page was loaded, so it saves nothing and is loaded again. */
export class SignedOutError extends Error {
  constructor() {
    super('a user has signed out of this browser')
  }
}

let opening: Promise<IDBPDatabase<Schema>> | undefined
let isBenchmark = false
/** The last sign-out before this page was loaded, or null if there was none. */
let knownSignOut: string | null | undefined

/** Use an empty database of its own on this page from now on, and leave the user's alone. */
export async function switchToEmptyBenchmarkDatabase(): Promise<void> {
  const before = opening
  isBenchmark = true
  opening = undefined
  ;(await before)?.close()
  await deleteDB(BENCHMARK_NAME)
}

/**
 * Do something with the database, whole or not at all. If a user has signed out since this page was
 * loaded, it throws a SignedOutError and loads the page again (ADR 0035).
 *
 * The work may only wait for the database itself, or the transaction ends early. A strict one has
 * reached the disk when this returns, so not even a power cut undoes it.
 */
export async function transact<Result>(
  durability: 'strict' | 'relaxed',
  work: (transaction: Transaction) => Promise<Result>,
): Promise<Result> {
  const database = await openDatabase()
  const transaction = database.transaction([...STORES], 'readwrite', { durability })
  try {
    await checkSignOut(transaction)
    const result = await work(transaction)
    await transaction.done
    return result
  } catch (error) {
    const ended = transaction.done.catch(() => undefined)
    try {
      transaction.abort()
    } catch {
      // It has ended already, because it was a request that failed.
    }
    await ended
    throw error
  }
}

/** Every key that starts with these parts. An array sorts after any text or number. */
export function keysUnder(start: string[]): IDBKeyRange {
  return IDBKeyRange.bound(start, [...start, []])
}

export function newRandomId(): string {
  // Not crypto.randomUUID, which browsers offer only over HTTPS and on localhost.
  const bytes = crypto.getRandomValues(new Uint8Array(RANDOM_ID_BYTES))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function checkSignOut(transaction: Transaction): Promise<void> {
  const last = await transaction.objectStore('signOut').get(CURRENT)
  if (knownSignOut === undefined) knownSignOut = last ?? null
  // None means that the browser lost what was saved here, and the page saves it again.
  else if (last !== undefined && last !== knownSignOut) {
    // Not only the saved trips have to go, but also those in this page and its address.
    location.replace('/')
    throw new SignedOutError()
  }
}

async function openDatabase(): Promise<IDBPDatabase<Schema>> {
  opening ??= openDB<Schema>(isBenchmark ? BENCHMARK_NAME : NAME, VERSION, {
    upgrade(database) {
      for (const store of STORES) {
        if (!database.objectStoreNames.contains(store)) database.createObjectStore(store)
      }
    },
    // The browser or another tab wants to delete or upgrade it.
    blocking(_current, _blocked, event) {
      opening = undefined
      ;(event.target as IDBDatabase).close()
    },
    terminated() {
      opening = undefined
    },
  })
  try {
    return await opening
  } catch (error) {
    opening = undefined
    throw error
  }
}
