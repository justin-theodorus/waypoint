import { useEffect, useState } from 'react'
import { startAsUser } from '@/offline/LocalTrip'
import { hasUnsent, TripSync } from '@/trip/TripSync'

/**
 * Send what is pending in the user's other trips, which no page keeps in step.
 *
 * Returns whether some of it cannot be sent now.
 */
export function useSendPending(
  userId: string,
  openTripId: string | undefined,
  signIns: number,
): boolean {
  const [isWaiting, setIsWaiting] = useState(false)

  useEffect(() => {
    let isOver = false
    const syncs: TripSync[] = []
    const disconnects: (() => void)[] = []
    startAsUser(userId)
      .then((tripIds) => {
        if (isOver) return
        for (const tripId of tripIds)
          if (tripId !== openTripId) disconnects.push(sendPending(tripId))
      })
      // The trips themselves say so when they are opened.
      .catch((error: unknown) => console.error('Pending operations cannot be read', error))
    return () => {
      isOver = true
      for (const disconnect of disconnects) disconnect()
      setIsWaiting(false)
    }

    function sendPending(tripId: string): () => void {
      const sync = new TripSync(tripId, userId, { isInBackground: true })
      const disconnect = sync.connect()
      syncs.push(sync)
      sync.subscribe(() => {
        if (sync.getState().connection === 'online') disconnect()
        if (!isOver) setIsWaiting(syncs.some((each) => hasUnsent(each.getState())))
      })
      return disconnect
    }
  }, [userId, openTripId, signIns])

  return isWaiting
}
