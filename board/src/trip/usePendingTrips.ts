import { useEffect } from 'react'
import { findPendingTrips } from '@/offline/LocalTrip'
import { TripSync } from '@/trip/TripSync'

/** Send what is pending in the user's other trips, which no page keeps in step. */
export function usePendingTrips(userId: string, openTripId: string | undefined): void {
  useEffect(() => {
    let isOver = false
    const stops: (() => void)[] = []
    findPendingTrips(userId)
      .then((tripIds) => {
        if (isOver) return
        for (const tripId of tripIds) if (tripId !== openTripId) stops.push(sendPending(tripId))
      })
      // The trips themselves say so when they are opened.
      .catch((error: unknown) => console.error('Pending operations cannot be read', error))
    return () => {
      isOver = true
      for (const stop of stops) stop()
    }

    function sendPending(tripId: string): () => void {
      const sync = new TripSync(tripId, userId, { isInBackground: true })
      const stop = sync.connect()
      sync.subscribe(() => {
        if (sync.getState().connection === 'online') stop()
      })
      return stop
    }
  }, [userId, openTripId])
}
