import type { Trip, User } from '@/api'
import { transact, type Transaction } from '@/offline/database'

const CURRENT = 'current'
/** Tells every page in this browser which trip is gone. */
const GONE_TRIPS = 'waypoint/gone-trips'

/** Whoever signed in last in this browser, or null if nobody has. */
export const readUser = (): Promise<User | null> =>
  transact(
    'relaxed',
    async (transaction) => (await transaction.objectStore('user').get(CURRENT)) ?? null,
  )

export async function saveUser({ id, email }: User): Promise<void> {
  await transact('strict', (transaction) =>
    transaction.objectStore('user').put({ id, email }, CURRENT),
  )
}

/** The user's trips as they were when the server last listed them, or null if it never has. */
export const readTrips = (userId: string): Promise<readonly Trip[] | null> =>
  transact(
    'relaxed',
    async (transaction) => (await transaction.objectStore('trips').get(userId)) ?? null,
  )

export async function saveTrips(userId: string, trips: readonly Trip[]): Promise<void> {
  await transact('relaxed', (transaction) => transaction.objectStore('trips').put(trips, userId))
}

/** Take a trip off the saved list, as part of a transaction. Call tellTripGone after it. */
export async function dropTrip(
  transaction: Transaction,
  userId: string,
  tripId: string,
): Promise<void> {
  const store = transaction.objectStore('trips')
  const saved = await store.get(userId)
  if (!saved) return
  await store.put(
    saved.filter(({ id }) => id !== tripId),
    userId,
  )
}

export function tellTripGone(userId: string, tripId: string): void {
  const channel = new BroadcastChannel(GONE_TRIPS)
  channel.postMessage([userId, tripId])
  channel.close()
}

/** Returns a function that stops listening. */
export function onTripGone(userId: string, listener: (tripId: string) => void): () => void {
  const channel = new BroadcastChannel(GONE_TRIPS)
  channel.addEventListener('message', ({ data }: MessageEvent<[string, string]>) => {
    if (data[0] === userId) listener(data[1])
  })
  return () => channel.close()
}
