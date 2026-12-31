import { ArrowLeft, UserPlus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { Role, User } from '@/api'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { StorageWarning } from '@/offline/StorageWarning'
import { Sharing } from '@/sharing/Sharing'
import { Board } from '@/trip/Board'
import { ConnectionIndicator } from '@/trip/ConnectionIndicator'
import { ReadOnlyBoard } from '@/trip/ReadOnlyBoard'
import { TripHeader } from '@/trip/TripHeader'
import { hasUnsent, type TripState } from '@/trip/TripSync'
import { useTripSync } from '@/trip/useTripSync'

interface Props {
  user: User
  signIns: number
  /** Whether changes to some other trip cannot be sent now. */
  hasUnsentElsewhere: boolean
  onSignedOut: () => void
}

export function TripPage(props: Props) {
  const { tripId = '' } = useParams()
  return <OpenTrip key={tripId} tripId={tripId} {...props} />
}

function OpenTrip({
  tripId,
  user,
  signIns,
  hasUnsentElsewhere,
  onSignedOut,
}: Props & { tripId: string }) {
  const { sync, state } = useTripSync(tripId, user.id, signIns)
  const { status, connection, trip, role } = state
  const isUsable = status === 'open' || status === 'signed-out'
  const [isSharing, setIsSharing] = useState(false)

  useEffect(() => {
    if (status === 'signed-out') onSignedOut()
  }, [status, onSignedOut])

  return (
    <div data-wide className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <Button asChild variant="link" className="px-0">
          <Link to="/">
            <ArrowLeft />
            Your trips
          </Link>
        </Button>
        {isUsable && <ConnectionIndicator status={connection} />}
      </div>
      <Notice state={state} />
      {(hasUnsent(state) || hasUnsentElsewhere) && <StorageWarning />}
      {trip && isUsable && (
        <>
          <div className="flex items-start justify-between gap-4">
            <TripHeader trip={trip} sync={sync} canEdit={canEdit(role)} />
            {role === 'owner' && (
              <Button
                variant="outline"
                aria-expanded={isSharing}
                onClick={() => setIsSharing(!isSharing)}
              >
                <UserPlus />
                Share
              </Button>
            )}
          </div>
          {role === 'viewer' && (
            <p className="text-sm text-muted-foreground">
              You can follow this trip, but not change it.
            </p>
          )}
          {isSharing && role === 'owner' && (
            <Sharing key={signIns} tripId={tripId} onSignedOut={onSignedOut} />
          )}
          {canEdit(role) ? <Board trip={trip} sync={sync} /> : <ReadOnlyBoard trip={trip} />}
        </>
      )}
    </div>
  )
}

const canEdit = (role: Role | null) => role === 'owner' || role === 'editor'

const FAILED_CHANGES = {
  refused: 'Changes you made here were not accepted, so they are not on the trip.',
  unsaved: 'Your last change could not be saved in this browser, so it is not on the trip.',
}

function Notice({ state }: { state: TripState }) {
  const { failedChange } = state
  const message = explain(state)
  return (
    <>
      {failedChange && (
        <Alert variant="destructive">
          <AlertTitle>{FAILED_CHANGES[failedChange]}</AlertTitle>
        </Alert>
      )}
      {message && (
        <Alert>
          <AlertTitle>{message}</AlertTitle>
        </Alert>
      )}
    </>
  )
}

function explain({ status, connection, trip, role }: TripState): string | null {
  switch (status) {
    case 'open':
      if (connection === 'offline') {
        if (!trip)
          return 'This trip is not saved in this browser yet. It opens when you are online.'
        return canEdit(role)
          ? 'You are offline. Your changes are saved in this browser and sent when you are back online.'
          : 'You are offline. You see the trip as it was when you were last online.'
      }
      return trip ? null : 'Opening the trip.'
    case 'signed-out':
      return trip ? null : 'This trip is not saved in this browser yet. Sign in to open it.'
    case 'no-access':
      return 'This trip does not exist, or you are not a member of it.'
    case 'unreadable':
      return 'This trip cannot be shown. Reload the page to try again.'
    case 'outdated':
      return 'A newer version of Waypoint has been used in this browser. Reload the page and update to open this trip. Your changes are still saved.'
    case 'no-storage':
      return 'This browser does not let Waypoint save the trip. Free up some space or leave private browsing, then reload the page.'
  }
}
