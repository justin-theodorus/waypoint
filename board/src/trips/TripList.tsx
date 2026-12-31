import type { Trip } from '@/api'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const ROLE_NAMES = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' } as const
const DAY_MS = 24 * 60 * 60 * 1000
// Trip dates belong to no time zone, so they are read and shown in the same one.
const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })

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
              <CardTitle className="break-words">{trip.name}</CardTitle>
              <CardDescription className="break-words">
                {trip.destination}, {formatDates(trip)}
              </CardDescription>
              <CardAction className="text-muted-foreground">{ROLE_NAMES[trip.role]}</CardAction>
            </CardHeader>
          </Card>
        </li>
      ))}
    </ul>
  )
}

function formatDates({ start_date, day_count }: Trip): string {
  const first = Date.parse(start_date)
  return DATE_FORMAT.formatRange(first, first + (day_count - 1) * DAY_MS)
}
