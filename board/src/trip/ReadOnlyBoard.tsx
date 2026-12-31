import type { Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { DayColumn } from '@/trip/DayColumn'
import { DayRow } from '@/trip/DayRow'
import { IdeasColumn } from '@/trip/IdeasColumn'
import { ReadOnlyStopCard } from '@/trip/StopCard'

/** Ideas and the days of a trip for someone who may follow it but not change it. */
export function ReadOnlyBoard({ trip }: { trip: Trip }) {
  return (
    <DayRow>
      <IdeasColumn stops={trip.ideas}>
        {(stop) => <ReadOnlyStopCard key={idKey(stop.id)} stop={stop} />}
      </IdeasColumn>
      {trip.days.map((day, index) => (
        <DayColumn key={idKey(day.id)} day={day} number={index + 1}>
          {(stop) => <ReadOnlyStopCard stop={stop} />}
        </DayColumn>
      ))}
    </DayRow>
  )
}
