import { useEffect, useState } from 'react'
import { ApiError, createTrip, getTrips, type NewTrip, type Trip, type User } from '@/api'
import { Button } from '@/components/ui/button'
import { LoadError } from '@/LoadError'
import { NewTripForm } from '@/trips/NewTripForm'
import { TripList } from '@/trips/TripList'

interface Props {
  user: User
  onSignedOut: () => void
}

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'signed-out' }
  | { status: 'ready'; trips: readonly Trip[] }

export function Trips({ user, onSignedOut }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [isCreating, setIsCreating] = useState(false)

  useEffect(() => {
    if (loaded.status === 'loading') void loadTrips().then(setLoaded)
    if (loaded.status === 'signed-out') onSignedOut()
  }, [loaded.status, onSignedOut])

  if (loaded.status === 'failed') {
    return <LoadError message={loaded.message} onRetry={() => setLoaded({ status: 'loading' })} />
  }
  if (loaded.status !== 'ready') return null
  const { trips } = loaded

  async function create(newTrip: NewTrip) {
    try {
      const trip = await createTrip(newTrip)
      const byStartDate = [...trips, trip].toSorted((a, b) =>
        a.start_date.localeCompare(b.start_date),
      )
      setLoaded({ status: 'ready', trips: byStartDate })
      setIsCreating(false)
    } catch (cause) {
      if (cause instanceof ApiError && cause.isSignedOut) onSignedOut()
      else throw cause
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-medium">Your trips</h2>
          <p className="truncate text-sm text-muted-foreground">Signed in as {user.email}</p>
        </div>
        {!isCreating && <Button onClick={() => setIsCreating(true)}>New trip</Button>}
      </div>
      {isCreating && <NewTripForm onCreate={create} onCancel={() => setIsCreating(false)} />}
      <TripList trips={trips} />
    </>
  )
}

async function loadTrips(): Promise<Loaded> {
  try {
    return { status: 'ready', trips: await getTrips() }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    return error.isSignedOut
      ? { status: 'signed-out' }
      : { status: 'failed', message: error.message }
  }
}
