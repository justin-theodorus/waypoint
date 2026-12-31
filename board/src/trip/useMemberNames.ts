import type { Trip } from '@waypoint/core'
import { useEffect, useState } from 'react'
import { getMemberNames, type MemberName } from '@/api'
import { readNames, saveNames } from '@/offline/savedNames'
import { allStops } from '@/trip/places'

/** What to call a user of the trip. */
export type NameOf = (userId: string) => string

interface Known {
  readonly members: readonly MemberName[]
  /** Those who had voted when the server was asked, or null for the names saved in this browser. */
  readonly voters: string | null
}

/** The names of the members, also without a connection if there was one before. */
export function useMemberNames(
  tripId: string,
  userId: string,
  { trip, isConnected }: { trip: Trip | null; isConnected: boolean },
): NameOf {
  const [known, setKnown] = useState<Known | null>(null)
  const voters = trip ? votersOn(trip) : ''

  useEffect(() => {
    readNames(userId, tripId).then(
      (saved) => setKnown((loaded) => loaded ?? (saved && { members: saved, voters: null })),
      (error: unknown) => console.error('The saved names of the members cannot be read', error),
    )
  }, [userId, tripId])

  // Again for each new voter, who may have joined the trip just now.
  useEffect(() => {
    if (!isConnected) return
    let isLatest = true
    async function load() {
      const loaded = await getMemberNames(tripId)
      if (!isLatest) return
      setKnown({ members: loaded, voters })
      await saveNames(userId, tripId, loaded)
    }
    load().catch((error: unknown) => {
      // The board works without them, and they are asked for again with the next connection.
      console.error('The names of the members could not be loaded or saved', error)
    })
    return () => {
      isLatest = false
    }
  }, [userId, tripId, isConnected, voters])

  return (id) => {
    if (id === userId) return 'You'
    const member = known?.members.find((each) => each.id === id)
    // Whoever is missing from an older list may have joined since.
    return member?.name ?? (known?.voters === voters ? 'Former member' : 'Member')
  }
}

/** Everyone who has a vote on the trip, as text that changes only when they do. */
function votersOn(trip: Trip): string {
  const votes = allStops(trip).flatMap(({ yesVotes, noVotes }) => [...yesVotes, ...noVotes])
  return [...new Set(votes)].toSorted().join(' ')
}
