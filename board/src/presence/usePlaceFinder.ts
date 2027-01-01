import { useEffect, useState } from 'react'
import { type Doing, PlaceFinder } from '@/presence/PlaceFinder'
import { usePresence } from '@/presence/PresenceContext'
import type { TripPresence } from '@/presence/TripPresence'

/** Show the others where the user is, as long as the page is open, also when the board changes. */
export function usePlaceFinder(presence: TripPresence): PlaceFinder {
  const [finder] = useState(() => new PlaceFinder((found) => presence.show(found)))
  useEffect(() => finder.start(), [finder])
  return finder
}

/** Tell it what the user does on the board. */
export function useDoing(doing: Doing): void {
  const { finder } = usePresence()
  // Also when nothing here is new, because what the user is on may have moved away.
  useEffect(() => finder.setDoing(doing))
}
