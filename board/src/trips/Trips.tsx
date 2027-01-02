import { useState } from 'react'
import type { NewTrip, User } from '@/api'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { LoadError } from '@/LoadError'
import { NotAcceptedChanges } from '@/not-accepted/NotAcceptedChanges'
import { StorageWarning } from '@/offline/StorageWarning'
import { SignOut } from '@/sign-in/SignOut'
import { DisplayName } from '@/trips/DisplayName'
import { NewTripForm } from '@/trips/NewTripForm'
import { TripList } from '@/trips/TripList'
import type { UserTrips } from '@/trips/useTrips'

interface Props {
  user: User
  list: UserTrips
  /** Whether changes to some trip cannot be sent now. */
  hasUnsent: boolean
}

export function Trips({ user, list, hasUnsent }: Props) {
  const { trips, problem, retry, create, renameUser } = list
  const [isCreating, setIsCreating] = useState(false)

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
        <div className="flex shrink-0 gap-2">
          <SignOut user={user} />
          {trips && !isCreating && <Button onClick={() => setIsCreating(true)}>New trip</Button>}
        </div>
      </div>
      <DisplayName user={user} onRename={renameUser} />
      <NotAcceptedChanges userId={user.id} />
      {problem && !trips && <LoadError message={problem} onRetry={retry} />}
      {problem && trips && (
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
      {trips && <TripList trips={trips} />}
    </>
  )
}
