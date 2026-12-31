import type { Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { DayColumn } from '@/trip/DayColumn'
import { DayRow } from '@/trip/DayRow'
import { IdeasColumn } from '@/trip/IdeasColumn'
import { ReadOnlyStopCard } from '@/trip/StopCard'
import type { NameOf } from '@/trip/useMemberNames'
import { VoteTally } from '@/trip/Votes'

/** Ideas and the days of a trip for someone who may follow it but not change it. */
export function ReadOnlyBoard({ trip, nameOf }: { trip: Trip; nameOf: NameOf }) {
  const renderStop = (stop: Stop) => (
    <ReadOnlyStopCard stop={stop} votes={<VoteTally stop={stop} nameOf={nameOf} />} />
  )
  return (
    <DayRow>
      <IdeasColumn stops={trip.ideas}>{renderStop}</IdeasColumn>
      {trip.days.map((day, index) => (
        <DayColumn key={idKey(day.id)} day={day} number={index + 1}>
          {renderStop}
        </DayColumn>
      ))}
    </DayRow>
  )
}
