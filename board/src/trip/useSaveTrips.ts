import { useEffect } from 'react'
import { startAsUser } from '@/offline/LocalTrip'
import { TripSync } from '@/trip/TripSync'

/** Keep a copy of these trips in this browser, also of those that were never opened here. */
export function useSaveTrips(userId: string, tripIds: readonly string[]): void {
  useEffect(() => {
    const stopping = new AbortController()
    saveEach(userId, tripIds, stopping.signal).catch((error: unknown) =>
      console.error('The trips could not be saved in this browser', error),
    )
    return () => stopping.abort()
  }, [userId, tripIds])
}

/** One after the other, so that a long list does not slow down the trip that is open. */
async function saveEach(userId: string, tripIds: readonly string[], signal: AbortSignal) {
  // Those are kept in step by useSendPending.
  const pending = new Set(await startAsUser(userId))
  for (const tripId of tripIds) {
    if (signal.aborted) return
    if (!pending.has(tripId)) await catchUpOnce(tripId, userId, signal)
  }
}

function catchUpOnce(tripId: string, userId: string, signal: AbortSignal): Promise<void> {
  const sync = new TripSync(tripId, userId, { isInBackground: true })
  return new Promise((resolve) => {
    const finish = () => {
      disconnect()
      resolve()
    }
    const disconnect = sync.connect()
    signal.addEventListener('abort', finish, { once: true })
    sync.subscribe(() => {
      const { status, connection } = sync.getState()
      if (status !== 'open' || connection === 'online') finish()
    })
  })
}
