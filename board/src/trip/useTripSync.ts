import { useEffect, useState, useSyncExternalStore } from 'react'
import { TripSync } from '@/trip/TripSync'

/** Keeps a trip in step while the component is shown. Another trip needs another component key. */
export function useTripSync(tripId: string, userId: string) {
  const [sync] = useState(() => new TripSync(tripId, userId))
  useEffect(() => sync.connect(), [sync])
  return { sync, state: useSyncExternalStore(sync.subscribe, sync.getState) }
}
