import { type NotAccepted, transact, type Transaction } from '@/offline/database'

/** Tells every page in this browser that the lists have changed. */
const CHANNEL = 'waypoint/not-accepted'

/** Add to what was not accepted on a trip, as part of a transaction. Call tellNotAccepted after it. */
export async function noteNotAccepted(
  transaction: Transaction,
  userId: string,
  { tripId, tripName, changes }: NotAccepted,
): Promise<void> {
  const store = transaction.objectStore('notAccepted')
  const earlier = await store.get([userId, tripId])
  await store.put({ tripId, tripName, changes: [...(earlier?.changes ?? []), ...changes] }, [
    userId,
    tripId,
  ])
}

export function tellNotAccepted(): void {
  const channel = new BroadcastChannel(CHANNEL)
  channel.postMessage(null)
  channel.close()
}

/** Returns a function that stops listening. */
export function onNotAccepted(listener: () => void): () => void {
  const channel = new BroadcastChannel(CHANNEL)
  channel.addEventListener('message', listener)
  return () => channel.close()
}

/** What was not accepted on each of the user's trips, and not discarded since. */
export const readNotAccepted = (userId: string): Promise<readonly NotAccepted[]> =>
  transact('relaxed', (transaction) =>
    transaction.objectStore('notAccepted').getAll(IDBKeyRange.bound([userId], [userId, []])),
  )

/** Forget what someone has seen, but not what was added to it meanwhile. */
export async function discardNotAccepted(
  userId: string,
  { tripId, changes }: NotAccepted,
): Promise<void> {
  await transact('relaxed', async (transaction) => {
    const store = transaction.objectStore('notAccepted')
    const saved = await store.get([userId, tripId])
    // Another tab may have discarded some of them already, so their number says nothing.
    const seen = new Set(changes.map((change) => JSON.stringify(change)))
    const unseen = saved?.changes.filter((change) => !seen.has(JSON.stringify(change))) ?? []
    if (saved && unseen.length > 0) await store.put({ ...saved, changes: unseen }, [userId, tripId])
    else await store.delete([userId, tripId])
  })
  tellNotAccepted()
}
