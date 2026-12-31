import type { Trip } from '@waypoint/core'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { MAX_DAYS, MAX_STOPS } from '@/limits'
import { allStops } from '@/trip/places'

const DAYS_LEFT_WARNING = 5
const STOPS_LEFT_WARNING = 50

/** Explains the limits on days and stops once a trip comes near them. */
export function SizeLimits({ trip }: { trip: Trip }) {
  return (
    <>
      <SizeLimit
        unit="day"
        count={trip.days.length}
        max={MAX_DAYS}
        warnFrom={MAX_DAYS - DAYS_LEFT_WARNING}
      />
      <SizeLimit
        unit="stop"
        count={allStops(trip).length}
        max={MAX_STOPS}
        warnFrom={MAX_STOPS - STOPS_LEFT_WARNING}
      />
    </>
  )
}

interface LimitProps {
  unit: 'day' | 'stop'
  count: number
  max: number
  warnFrom: number
}

function SizeLimit({ unit, count, max, warnFrom }: LimitProps) {
  if (count < warnFrom) return null
  return (
    <Alert>
      <AlertTitle>
        {count < max
          ? `This trip has ${count} of ${max} ${unit}s.`
          : `This trip has ${count} ${unit}s, and that is the limit. Delete a ${unit} to add or restore another.`}
      </AlertTitle>
    </Alert>
  )
}
