import { Alert, AlertTitle } from '@/components/ui/alert'
import { MAX_STOPS } from '@/limits'

const STOPS_LEFT_WARNING = 50

/** Explains the limit on stops once a trip comes near it. */
export function StopLimit({ count }: { count: number }) {
  if (count < MAX_STOPS - STOPS_LEFT_WARNING) return null
  return (
    <Alert>
      <AlertTitle>
        {count < MAX_STOPS
          ? `This trip has ${count} of ${MAX_STOPS} stops.`
          : `This trip has ${count} stops, and that is the limit. Delete a stop to add or restore another.`}
      </AlertTitle>
    </Alert>
  )
}
