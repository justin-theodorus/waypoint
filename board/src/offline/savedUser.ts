import type { Trip, User } from '@/api'
import { transact } from '@/offline/database'

const CURRENT = 'current'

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
