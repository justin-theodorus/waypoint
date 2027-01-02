import { useEffect, useRef, useState } from 'react'
import {
  ApiError,
  createTrip,
  getMe,
  getTrips,
  type NewTrip,
  setDisplayName,
  type Trip,
  type User,
} from '@/api'
import { onTripGone, readTrips, saveTrips } from '@/offline/savedUser'

const RETRY_DELAY_MS = 2_000

interface Options {
  readonly userId: string
  /** The list is read again when this changes, because it may be a trip they have just joined. */
  readonly openTripId: string | undefined
  readonly signIns: number
  readonly onSignedOut: () => void
  /** Called with who the user is, as the server says. */
  readonly onUserRead: (user: User) => void
}

export type UserTrips = ReturnType<typeof useTrips>

/**
 * The user's trips, at first as this browser saved them and then as the server lists them.
 *
 * Use it on every page, so that the list is there without a network whatever was opened before.
 */
export function useTrips({ userId, openTripId, signIns, onSignedOut, onUserRead }: Options) {
  const [trips, setTrips] = useState<readonly Trip[] | null>(null)
  /** The last list that the server gave this page, and never a saved one. */
  const [listed, setListed] = useState<readonly Trip[] | null>(null)
  /** Why the server's list is not shown, if it is not. */
  const [problem, setProblem] = useState<string | null>(null)
  /** Goes up when the list has to be read again on the same page. */
  const [refreshes, setRefreshes] = useState(0)
  /** Goes up when the user's name begins to change and when it has changed. */
  const nameChangeCount = useRef(0)

  useEffect(() => {
    let isOver = false
    let retrying: ReturnType<typeof setTimeout> | undefined
    void load()
    return () => {
      isOver = true
      clearTimeout(retrying)
    }

    async function load() {
      const saved = await readSaved(userId)
      if (isOver) return
      if (saved) setTrips((now) => now ?? saved)
      await ask()
    }

    async function ask() {
      const nameChangesBefore = nameChangeCount.current
      try {
        const [listed, me] = await Promise.all([getTrips(), getMe()])
        if (isOver) return
        if (me.id !== userId) {
          // Someone else has signed in, and these are their trips.
          onSignedOut()
          return
        }
        // An answer from before the name was changed may still have the old one.
        if (nameChangeCount.current === nameChangesBefore) onUserRead(me)
        setTrips(listed)
        setListed(listed)
        setProblem(null)
        keep(userId, listed)
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        if (isOver) return
        setProblem(error.message)
        if (error.isSignedOut) onSignedOut()
        else retrying = setTimeout(() => void ask(), RETRY_DELAY_MS)
      }
    }
  }, [userId, openTripId, signIns, refreshes, onSignedOut, onUserRead])

  useEffect(() => {
    const refresh = () => setRefreshes((now) => now + 1)
    // An installed app can stay open in the background for days.
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  useEffect(
    () =>
      onTripGone(userId, (gone) => setTrips((now) => now?.filter(({ id }) => id !== gone) ?? null)),
    [userId],
  )

  return {
    trips,
    listed,
    problem,
    refreshes,
    retry: () => setRefreshes(refreshes + 1),
    /** Throws an ApiError that the form can show. */
    create: async (newTrip: NewTrip) => {
      try {
        const trip = await createTrip(newTrip)
        const byStartDate = [...(trips ?? []), trip].toSorted((a, b) =>
          a.start_date.localeCompare(b.start_date),
        )
        setTrips(byStartDate)
        keep(userId, byStartDate)
      } catch (error) {
        if (error instanceof ApiError && error.isSignedOut) onSignedOut()
        throw error
      }
    },
    /** Change the user's display name, or remove it with null. Throws an ApiError too. */
    renameUser: async (name: string | null) => {
      nameChangeCount.current += 1
      const change = nameChangeCount.current
      try {
        const user = await setDisplayName(userId, name)
        // The answer to an earlier change can come last.
        if (nameChangeCount.current !== change) return
        nameChangeCount.current += 1
        onUserRead(user)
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
