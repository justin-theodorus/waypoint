import type { Trip, User } from '@/api'
import {
  CURRENT,
  keysUnder,
  newRandomId,
  type SavedUser,
  transact,
  type Transaction,
} from '@/offline/database'

/** Tells every page in this browser which trip is gone. */
const GONE_TRIPS = 'waypoint/gone-trips'

/** Whoever signed in last in this browser, or null if nobody has. */
export const readUser = (): Promise<SavedUser | null> =>
  transact(
    'relaxed',
    async (transaction) => (await transaction.objectStore('user').get(CURRENT)) ?? null,
  )

/** Also decides that they do not want to sign out. */
export async function saveUser(user: User): Promise<void> {
  await transact('strict', (transaction) =>
    transaction.objectStore('user').put(withoutNote(user), CURRENT),
  )
}

/** Save who it is, unless that is known already. */
export async function noteUser(user: User): Promise<void> {
  await transact('strict', async (transaction) => {
    const store = transaction.objectStore('user')
    if ((await store.get(CURRENT))?.id !== user.id) await store.put(withoutNote(user), CURRENT)
  })
}

/** Save the user's display name, unless someone else has signed in meanwhile. */
export async function saveDisplayName(user: User): Promise<void> {
  await transact('relaxed', async (transaction) => {
    const store = transaction.objectStore('user')
    const saved = await store.get(CURRENT)
    if (saved?.id !== user.id || saved.display_name === user.display_name) return
    // They may want to sign out, which a new name does not change.
    const note = saved.isSigningOut ? { isSigningOut: true } : {}
    await store.put({ ...withoutNote(user), ...note }, CURRENT)
  })
}

const withoutNote = ({ id, email, display_name }: SavedUser): User => ({
  id,
  email,
  ...(display_name !== undefined && { display_name }),
})

/** Count the user's trips with changes that are only in this browser, and that signing out deletes. */
export const countTripsWithLosses = (userId: string): Promise<number> =>
  transact('relaxed', async (transaction) => (await readTripsWithLosses(transaction, userId)).size)

async function readTripsWithLosses(
  transaction: Transaction,
  userId: string,
): Promise<ReadonlySet<string>> {
  const keys = await Promise.all([
    transaction.objectStore('pending').getAllKeys(keysUnder([userId])),
    transaction.objectStore('notAccepted').getAllKeys(keysUnder([userId])),
  ])
  return new Set(keys.flat().map(([, tripId]) => tripId))
}

/** Whether a sign-out can go on, and if not why. */
export type Consent = 'noted' | 'someone-else' | { tripsWithLosses: number }

/**
 * Remember that the user wants to sign out, so that it can be finished if the page is closed. It
 * stands for what they agreed to lose, so a later change removes it (see goOnAfterChange).
 *
 * If changes to more trips than they agreed to would be lost, it returns their number instead.
 */
export async function noteSigningOut(user: User, agreedCount: number): Promise<Consent> {
  return transact('strict', async (transaction) => {
    const tripsWithLosses = (await readTripsWithLosses(transaction, user.id)).size
    if (tripsWithLosses > agreedCount) return { tripsWithLosses }
    const store = transaction.objectStore('user')
    const saved = await store.get(CURRENT)
    if (saved && saved.id !== user.id) return 'someone-else'
    await store.put({ ...withoutNote(user), isSigningOut: true }, CURRENT)
    return 'noted'
  })
}

/** Someone who makes a change has gone on, and was not asked whether they want to lose it. */
export async function goOnAfterChange(transaction: Transaction): Promise<void> {
  const store = transaction.objectStore('user')
  const user = await store.get(CURRENT)
  if (user?.isSigningOut) await store.put(withoutNote(user), CURRENT)
}

/**
 * Delete everything of this user, and stop every page that is open now from saving anything more.
 * What other users have here stays. Returns false and deletes nothing if the user made changes that
 * would be lost after they chose to sign out. If that choice could not be noted, give the number of
 * trips that they agreed to lose changes to.
 */
export async function deleteUser(userId: string, agreedCount = 0): Promise<boolean> {
  return transact('strict', async (transaction) => {
    const replica = await transaction.objectStore('replica').get(CURRENT)
    const user = await transaction.objectStore('user').get(CURRENT)
    const hasNote = user?.id !== userId || user.isSigningOut
    if (!hasNote && (await readTripsWithLosses(transaction, userId)).size > agreedCount) {
      return false
    }
    const own = keysUnder([userId])
    await Promise.all([
      transaction.objectStore('operations').delete(own),
      transaction.objectStore('pending').delete(own),
      transaction.objectStore('snapshots').delete(own),
      transaction.objectStore('roles').delete(own),
      transaction.objectStore('memberNames').delete(own),
      transaction.objectStore('notAccepted').delete(own),
      transaction.objectStore('trips').delete(userId),
      replica?.userId === userId && transaction.objectStore('replica').delete(CURRENT),
      user?.id === userId && transaction.objectStore('user').delete(CURRENT),
      transaction.objectStore('signOut').put(newRandomId(), CURRENT),
    ])
    return true
  })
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
