import { useState } from 'react'
import type { NewTrip, User } from '@/api'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { LoadError } from '@/LoadError'
import { StorageWarning } from '@/offline/StorageWarning'
import { NewTripForm } from '@/trips/NewTripForm'
import { TripList } from '@/trips/TripList'
import { useTrips } from '@/trips/useTrips'

interface Props {
  user: User
  signIns: number
  /** Whether changes to some trip cannot be sent now. */
  hasUnsent: boolean
  onSignedOut: () => void
  onLoaded: (tripIds: readonly string[]) => void
}

export function Trips({ user, hasUnsent, ...options }: Props) {
  const { trips, problem, retry, create } = useTrips({ userId: user.id, ...options })
  const [isCreating, setIsCreating] = useState(false)

  if (!trips) return problem ? <LoadError message={problem} onRetry={retry} /> : null

  async function createAndClose(newTrip: NewTrip) {
    await create(newTrip)
    setIsCreating(false)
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
      {problem && (
        <Alert>
          <AlertTitle>These are your trips as this browser last saw them.</AlertTitle>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={retry}>
              Retry
            </Button>
          </AlertAction>
        </Alert>
      )}
      {hasUnsent && <StorageWarning />}
      {isCreating && (
        <NewTripForm onCreate={createAndClose} onCancel={() => setIsCreating(false)} />
      )}
      <TripList trips={trips} />
    </>
  )
}
