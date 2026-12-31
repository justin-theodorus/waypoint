import { useEffect, useState } from 'react'
import { ApiError, createTrip, getTrips, type NewTrip, type Trip } from '@/api'
import { readTrips, saveTrips } from '@/offline/savedLists'

interface Options {
  readonly userId: string
  readonly signIns: number
  readonly onSignedOut: () => void
  /** Told the IDs of the trips when the server has listed them. */
  readonly onLoaded: (tripIds: readonly string[]) => void
}

/** The user's trips, at first as this browser saved them and then as the server lists them. */
export function useTrips({ userId, signIns, onSignedOut, onLoaded }: Options) {
  const [trips, setTrips] = useState<readonly Trip[] | null>(null)
  /** Why the server's list is not shown, if it is not. */
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let isOver = false
    void load()
    return () => {
      isOver = true
    }

    async function load() {
      const saved = await readSaved(userId)
      if (isOver) return
      if (saved) setTrips((now) => now ?? saved)
      try {
        const listed = await getTrips()
        if (isOver) return
        setTrips(listed)
        setProblem(null)
        onLoaded(listed.map(({ id }) => id))
        keep(userId, listed)
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        if (isOver) return
        setProblem(error.message)
        if (error.isSignedOut) onSignedOut()
      }
    }
  }, [userId, signIns, attempt, onSignedOut, onLoaded])

  useEffect(() => {
    const retry = () => setAttempt((now) => now + 1)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [])

  return {
    trips,
    problem,
    retry: () => setAttempt(attempt + 1),
    /** Throws an ApiError that the form can show. */
    create: async (newTrip: NewTrip) => {
      try {
        const trip = await createTrip(newTrip)
        const byStartDate = [...(trips ?? []), trip].toSorted((a, b) =>
          a.start_date.localeCompare(b.start_date),
        )
        setTrips(byStartDate)
        onLoaded(byStartDate.map(({ id }) => id))
        keep(userId, byStartDate)
      } catch (error) {
        if (error instanceof ApiError && error.isSignedOut) onSignedOut()
        throw error
      }
    },
  }
}

async function readSaved(userId: string): Promise<readonly Trip[] | null> {
  try {
    return await readTrips(userId)
  } catch (error) {
    console.error('The saved list of trips cannot be read', error)
    return null
  }
}

function keep(userId: string, trips: readonly Trip[]): void {
  saveTrips(userId, trips).catch((error: unknown) =>
    console.error('The list of trips could not be saved', error),
  )
}
