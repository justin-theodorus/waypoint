import type { Day } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { cn } from 'cn'
import { type ComponentProps, type ReactNode, type Ref, useId } from 'react'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { formatDay } from '@/dates'
import { PeopleOn } from '@/presence/PeopleOn'
import { StopList } from '@/trip/StopList'

interface Props extends Omit<ComponentProps<typeof StopList>, 'stops'> {
  ref?: Ref<HTMLElement>
  day: Day
  number: number
  isMoving?: boolean
  /** What stands beside the name of the day. */
  actions?: ReactNode
  /** What stands below the stops. */
  footer?: ReactNode
}

export function DayColumn({ ref, day, number, isMoving = false, actions, footer, ...list }: Props) {
  const headingId = useId()
  return (
    <section
      ref={ref}
      aria-labelledby={headingId}
      data-day={idKey(day.id)}
      className={cn('relative w-72 shrink-0 rounded-xl', isMoving && 'opacity-50 ring-2 ring-ring')}
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <h3 id={headingId}>Day {number}</h3>
          </CardTitle>
          {day.date && <CardDescription>{formatDay(day.date)}</CardDescription>}
          {actions && <CardAction className="-mr-2">{actions}</CardAction>}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <StopList stops={day.stops} {...list} />
          {footer}
        </CardContent>
      </Card>
      <PeopleOn target={{ type: 'day', id: day.id }} />
    </section>
  )
}

/** The day under the pointer during a drag. */
export function DraggedDay({ day, number }: { day: Day; number: number }) {
  return (
    <Card size="sm" className="w-72 cursor-grabbing shadow-lg">
      <CardHeader>
        <CardTitle>Day {number}</CardTitle>
        <CardDescription>{countStops(day.stops.length)}</CardDescription>
      </CardHeader>
    </Card>
  )
}

function countStops(count: number): string {
  if (count === 0) return 'No stops'
  return count === 1 ? '1 stop' : `${count} stops`
}
