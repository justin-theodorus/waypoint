import type { Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { useDoing } from '@/presence/usePlaceFinder'
import { DayColumn } from '@/trip/DayColumn'
import { DayRow } from '@/trip/DayRow'
import { IdeasColumn } from '@/trip/IdeasColumn'
import { ReadOnlyStopCard } from '@/trip/StopCard'
import type { NameOf } from '@/trip/MemberNames'
import { VoteTally } from '@/trip/Votes'

interface Props {
  trip: Trip
  userId: string
  nameOf: NameOf
}

/** Ideas and the days of a trip for someone who may follow it but not change it. */
export function ReadOnlyBoard({ trip, userId, nameOf }: Props) {
  useDoing({ dragging: null, opened: null, canPoint: false })
  const renderStop = (stop: Stop) => (
    <ReadOnlyStopCard
      stop={stop}
      votes={<VoteTally stop={stop} userId={userId} nameOf={nameOf} />}
    />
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
