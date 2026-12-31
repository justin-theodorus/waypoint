import type { Trip } from '@waypoint/core'
import { ArrowLeft } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useParams } from 'react-router'
import type { User } from '@/api'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { formatDates } from '@/dates'
import { Board } from '@/trip/Board'
import type { TripStatus } from '@/trip/TripSync'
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
  const { status, trip, isChangeRefused } = state
  const isOpen = status === 'live' || status === 'connecting'

  useEffect(() => {
    if (status === 'signed-out') onSignedOut()
  }, [status, onSignedOut])

  return (
    <div data-wide className="flex flex-col gap-4">
      <Button asChild variant="link" className="self-start px-0">
        <Link to="/">
          <ArrowLeft />
          Your trips
        </Link>
      </Button>
      <Notice status={status} hasTrip={trip !== null} isChangeRefused={isChangeRefused} />
      {trip && isOpen && (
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

interface NoticeProps {
  status: TripStatus
  hasTrip: boolean
  isChangeRefused: boolean
}

function Notice({ status, hasTrip, isChangeRefused }: NoticeProps) {
  const messages = {
    connecting: hasTrip
      ? 'Connection lost. Keep this page open, or changes you make now will be lost.'
      : 'Opening the trip.',
    live: null,
    'signed-out': null,
    'no-access': 'This trip does not exist, or you are not a member of it.',
    unreadable: 'This trip cannot be shown. Reload the page to try again.',
  }
  const message = messages[status]
  return (
    <>
      {isChangeRefused && (
        <Alert variant="destructive">
          <AlertTitle>Your last change was not accepted, so it is not on the trip.</AlertTitle>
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
