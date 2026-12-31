import { useEffect, useState, useSyncExternalStore } from 'react'
import { TripSync } from '@/trip/TripSync'

/**
 * Keeps a trip in step while the component is shown. Another trip needs another component key.
 *
 * It stops when the session expires, and starts again when signIns goes up.
 */
export function useTripSync(tripId: string, userId: string, signIns: number) {
  const [sync] = useState(() => new TripSync(tripId, userId))
  useEffect(() => sync.connect(), [sync, signIns])
  return { sync, state: useSyncExternalStore(sync.subscribe, sync.getState) }
}
