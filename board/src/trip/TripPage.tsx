import type { Trip } from '@waypoint/core'
import { ArrowLeft } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useParams } from 'react-router'
import type { User } from '@/api'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { formatDates } from '@/dates'
import { Board } from '@/trip/Board'
import { ConnectionIndicator } from '@/trip/ConnectionIndicator'
import type { TripState } from '@/trip/TripSync'
import { useTripSync } from '@/trip/useTripSync'

interface Props {
  user: User
  onSignedOut: () => void
}

export function TripPage(props: Props) {
  const { tripId = '' } = useParams()
  return <OpenTrip key={tripId} tripId={tripId} {...props} />
}

function OpenTrip({ tripId, user, onSignedOut }: Props & { tripId: string }) {
  const { sync, state } = useTripSync(tripId, user.id)
  const { status, connection, trip } = state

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
        {status === 'open' && <ConnectionIndicator status={connection} />}
      </div>
      <Notice state={state} />
      {trip && status === 'open' && (
        <>
          <TripHeader trip={trip} />
          <Board trip={trip} sync={sync} />
        </>
      )}
    </div>
  )
}

function TripHeader({ trip }: { trip: Trip }) {
  const dates = trip.startDate && formatDates(trip.startDate, trip.days.length)
  return (
    <div>
      <h2 className="text-lg font-medium break-words">{trip.name}</h2>
      <p className="text-sm break-words text-muted-foreground">
        {[trip.destination, dates].filter(Boolean).join(', ')}
      </p>
    </div>
  )
}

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

function explain({ status, connection, trip }: TripState): string | null {
  switch (status) {
    case 'open':
      if (connection === 'offline') {
        return trip
          ? 'You are offline. Your changes are saved in this browser and sent when you are back online.'
          : 'This trip is not saved in this browser yet. It opens when you are online.'
      }
      return trip ? null : 'Opening the trip.'
    case 'signed-out':
      return null
    case 'no-access':
      return 'This trip does not exist, or you are not a member of it.'
    case 'unreadable':
      return 'This trip cannot be shown. Reload the page to try again.'
    case 'no-storage':
      return 'This browser does not let Waypoint save the trip. Free up some space or leave private browsing, then reload the page.'
  }
}
