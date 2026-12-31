import { useEffect, useRef } from 'react'
import { findSavedTrips } from '@/offline/LocalTrip'
import { catchUpOnce } from '@/trip/useCopyTrips'
import type { UserTrips } from '@/trips/useTrips'

/**
 * Delete the copies of trips that the user was removed from or that were deleted, which nobody
 * would open again. The open trip does so itself.
 */
export function useForgetTrips(
  userId: string,
  { listed }: UserTrips,
  openTripId: string | undefined,
): void {
  const openTrip = useRef(openTripId)
  useEffect(() => {
    openTrip.current = openTripId
  }, [openTripId])

  // Not when another trip is opened, because the list is older than that.
  useEffect(() => {
    if (!listed) return
    const stopping = new AbortController()
    const listedIds = new Set(listed.map(({ id }) => id))
    const isGone = (tripId: string) => !listedIds.has(tripId) && tripId !== openTrip.current
    forgetEach(userId, isGone, stopping.signal).catch((error: unknown) =>
      console.error('The saved trips cannot be read', error),
    )
    return () => stopping.abort()
  }, [userId, listed])
}

async function forgetEach(
  userId: string,
  isGone: (tripId: string) => boolean,
  signal: AbortSignal,
) {
  for (const tripId of await findSavedTrips(userId)) {
    if (signal.aborted) return
    // Only what the server says about the trip itself deletes the copy, because lists get old.
    if (isGone(tripId)) await catchUpOnce(tripId, userId, signal)
  }
}
