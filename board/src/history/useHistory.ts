import type { Operation, OperationId, Trip } from '@waypoint/core'
import { comparePrecedence, idKey, InvalidOperationError, operationFromJson } from '@waypoint/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, getHistory, type HistoryRange } from '@/api'

interface Loaded {
  /** Newest first, with none missing between the first and the last. */
  readonly operations: readonly Operation[]
  readonly hasOlder: boolean
}

interface Options {
  /** The trip as it is shown, which changes when there may be more history. */
  readonly trip: Trip
  /** Whether the server has every change made here. */
  readonly isOnline: boolean
  readonly onSignedOut: () => void
}

/** The history of a trip from the server, kept up to date from its newest change on. */
export function useHistory(tripId: string, { trip, isOnline, onSignedOut }: Options) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isLoadingOlder, setIsLoadingOlder] = useState(false)
  const oldest = useRef<OperationId | null>(null)
  const queue = useRef(Promise.resolve())
  const isRefreshWaiting = useRef(false)

  const load = useCallback(
    async (range?: HistoryRange) => {
      try {
        const page = await readHistory(tripId, range)
        // Everything back to the oldest has the same oldest again.
        oldest.current = page.operations.at(-1)?.id ?? oldest.current
        setLoaded((before) => merge(before, page))
        setError(null)
      } catch (cause) {
        if (cause instanceof ApiError && cause.isSignedOut) onSignedOut()
        else setError(explain(cause))
      }
    },
    [tripId, onSignedOut],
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
      return load(oldest.current ? { back_to: idKey(oldest.current) } : undefined)
    })
  }, [inTurn, load])

  useEffect(() => {
    if (isOnline) void refresh()
  }, [refresh, trip, isOnline])

  async function loadOlder() {
    setIsLoadingOlder(true)
    await inTurn(async () => {
      if (oldest.current) await load({ before: idKey(oldest.current) })
    })
    setIsLoadingOlder(false)
  }

  return { loaded, error, isLoadingOlder, loadOlder, refresh }
}

async function readHistory(tripId: string, range?: HistoryRange): Promise<Loaded> {
  const page = await getHistory(tripId, range)
  return { operations: page.operations.map(operationFromJson), hasOlder: page.has_older }
}

/** Both together, whichever was asked for first, because operations never change. */
function merge(before: Loaded | null, page: Loaded): Loaded {
  if (!before) return page
  const all = new Map(
    [...before.operations, ...page.operations].map((each) => [idKey(each.id), each]),
  )
  const operations = [...all.values()].toSorted((a, b) => comparePrecedence(b, a))
  const last = page.operations.at(-1)
  const reachesEnd = !last || last === operations.at(-1)
  return { operations, hasOlder: reachesEnd ? page.hasOlder : before.hasOlder }
}

function explain(cause: unknown): string {
  if (cause instanceof ApiError) return cause.message
  if (!(cause instanceof InvalidOperationError)) throw cause
  console.error('The history has something this version cannot read', cause)
  return 'This history cannot be shown. Reload the page and update Waypoint to try again.'
}
