import type { Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { DayColumn } from '@/trip/DayColumn'
import { DayRow } from '@/trip/DayRow'
import { ReadOnlyStopCard } from '@/trip/StopCard'

/** The days of a trip for someone who may follow it but not change it. */
export function ReadOnlyBoard({ trip }: { trip: Trip }) {
  return (
    <DayRow>
      {trip.days.map((day, index) => (
        <DayColumn key={idKey(day.id)} day={day} number={index + 1}>
          {(stop) => <ReadOnlyStopCard stop={stop} />}
        </DayColumn>
      ))}
    </DayRow>
  )
}
