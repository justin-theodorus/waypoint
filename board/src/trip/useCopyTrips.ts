import { useEffect, useRef } from 'react'
import { startAsUser } from '@/offline/LocalTrip'
import { TripSync } from '@/trip/TripSync'
import type { UserTrips } from '@/trips/useTrips'

/** Keep a copy of the user's trips in this browser, also of those that were never opened here. */
export function useCopyTrips(
  userId: string,
  { trips, refreshes }: UserTrips,
  openTripId: string | undefined,
  signIns: number,
): void {
  // Not every new list is a reason to start again, only one with other trips.
  const tripIds = trips?.map(({ id }) => id).join(' ')
  const openTrip = useRef(openTripId)
  useEffect(() => {
    openTrip.current = openTripId
  }, [openTripId])

  useEffect(() => {
    if (!tripIds) return
    const stopping = new AbortController()
    // The page of the open trip keeps that one in step.
    const isOpen = (tripId: string) => tripId === openTrip.current
    saveEach(userId, tripIds.split(' '), isOpen, stopping.signal).catch((error: unknown) =>
      console.error('The trips could not be saved in this browser', error),
    )
    return () => stopping.abort()
  }, [userId, tripIds, refreshes, signIns])
}

/** One after the other, so that a long list does not slow down the trip that is open. */
async function saveEach(
  userId: string,
  tripIds: readonly string[],
  isOpen: (tripId: string) => boolean,
  signal: AbortSignal,
) {
  // Those are kept in step by useSendPending.
  const pending = new Set(await startAsUser(userId))
  for (const tripId of tripIds) {
    if (signal.aborted) return
    if (!pending.has(tripId) && !isOpen(tripId)) await catchUpOnce(tripId, userId, signal)
  }
}

/**
 * Bring the copy of a trip that no page shows in step with the server, or delete it if the server
 * says that the user has no access any more.
 */
export function catchUpOnce(tripId: string, userId: string, signal: AbortSignal): Promise<void> {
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
