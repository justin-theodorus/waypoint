import { createContext, useContext } from 'react'
import type { PlaceFinder } from '@/presence/PlaceFinder'
import type { TripPresence } from '@/presence/TripPresence'
import type { NameOf } from '@/trip/MemberNames'

interface PresenceOnPage {
  readonly presence: TripPresence
  readonly finder: PlaceFinder
  readonly nameOf: NameOf
}

/** For everything on the page of a trip that shows where people are. */
export const PresenceContext = createContext<PresenceOnPage | null>(null)

export function usePresence(): PresenceOnPage {
  const value = useContext(PresenceContext)
  if (!value) throw new Error('there is presence only on the page of a trip')
  return value
}
