import { Link } from 'react-router'
import type { Trip } from '@/api'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatDates } from '@/dates'

const ROLE_NAMES = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' } as const

export function TripList({ trips }: { trips: readonly Trip[] }) {
  if (trips.length === 0) {
    return <p className="text-muted-foreground">You have no trips yet. Create the first one.</p>
  }
  return (
    <ul className="flex flex-col gap-3">
      {trips.map((trip) => (
        <li key={trip.id}>
          <Card>
            <CardHeader>
              <CardTitle className="break-words">
                <Link to={`/trips/${trip.id}`} className="underline-offset-4 hover:underline">
                  {trip.name}
                </Link>
              </CardTitle>
              <CardDescription className="break-words">
                {trip.destination}, {formatDates(trip.start_date, trip.day_count)}
              </CardDescription>
              <CardAction className="text-muted-foreground">{ROLE_NAMES[trip.role]}</CardAction>
            </CardHeader>
          </Card>
        </li>
      ))}
    </ul>
  )
}
