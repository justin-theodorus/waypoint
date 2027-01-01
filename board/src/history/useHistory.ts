import type { Trip } from '@waypoint/core'
import { InvalidOperationError } from '@waypoint/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/api'
import { type LoadedHistory, readMissing, readNewest, readOlder } from '@/history/pages'

// Others can make many changes a second, and the server limits how often history is read (ADR 0033).
const REFRESH_INTERVAL_MS = 1_000

interface Options {
  /** The trip as it is shown, which changes when there may be more history. */
  readonly trip: Trip
  /** Whether the server has every change made here. */
  readonly isOnline: boolean
  readonly onSignedOut: () => void
}

/** The history of a trip from the server, kept up to date from its newest change on. */
export function useHistory(tripId: string, { trip, isOnline, onSignedOut }: Options) {
  const [loaded, setLoaded] = useState<LoadedHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isLoadingOlder, setIsLoadingOlder] = useState(false)
  // The same as the state, for the next one to start from.
  const latest = useRef<LoadedHistory | null>(null)
  const queue = useRef(Promise.resolve())
  const isRefreshWaiting = useRef(false)
  const refreshedAt = useRef(-REFRESH_INTERVAL_MS)

  const load = useCallback(
    async (read: (before: LoadedHistory | null) => Promise<LoadedHistory>) => {
      try {
        latest.current = await read(latest.current)
        setLoaded(latest.current)
        setError(null)
      } catch (cause) {
        if (cause instanceof ApiError && cause.isSignedOut) onSignedOut()
        else setError(explain(cause))
      }
    },
    [onSignedOut],
  )

  /** One after the other, because each has to start from what the one before has loaded. */
  const inTurn = useCallback((task: () => Promise<void>) => {
    const done = queue.current.then(task)
    // Whoever asked for it gets the error. The next one still has its turn.
    queue.current = done.catch(() => {})
    return done
  }, [])

  const refresh = useCallback(async () => {
    if (isRefreshWaiting.current) return
    isRefreshWaiting.current = true
    await inTurn(() => {
      isRefreshWaiting.current = false
      refreshedAt.current = performance.now()
      return load((before) => (before ? readMissing(tripId, before) : readNewest(tripId)))
    })
  }, [inTurn, load, tripId])

  useEffect(() => {
    if (!isOnline) return
    const nextAt = refreshedAt.current + REFRESH_INTERVAL_MS
    const timer = setTimeout(() => void refresh(), Math.max(0, nextAt - performance.now()))
    return () => clearTimeout(timer)
  }, [refresh, trip, isOnline])

  async function loadOlder() {
    setIsLoadingOlder(true)
    await inTurn(() => load((before) => (before ? readOlder(tripId, before) : readNewest(tripId))))
    setIsLoadingOlder(false)
  }

  return { loaded, error, isLoadingOlder, loadOlder, refresh }
}

function explain(cause: unknown): string {
  if (cause instanceof ApiError) return cause.message
  if (!(cause instanceof InvalidOperationError)) throw cause
  console.error('The history has something this version cannot read', cause)
  return 'This history cannot be shown. Reload the page and update Waypoint to try again.'
}
