import { useEffect, useState, useSyncExternalStore } from 'react'
import { MemberNames, type Names } from '@/trip/MemberNames'

/** The names of the members of a trip. Another trip needs another component key. */
export function useMemberNames(tripId: string, userId: string, isConnected: boolean): Names {
  const [names] = useState(() => new MemberNames(tripId, userId))
  useEffect(() => void names.readSaved(), [names])
  useEffect(() => (isConnected ? names.connect() : undefined), [names, isConnected])
  return useSyncExternalStore(names.subscribe, names.getState)
}
