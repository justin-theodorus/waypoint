import type { Day, Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { cn } from 'cn'
import { Fragment, type ReactNode, type Ref, useId } from 'react'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { formatDay } from '@/dates'
import { LandingLine } from '@/trip/LandingLine'

interface Props {
  ref?: Ref<HTMLElement>
  day: Day
  number: number
  isMoving?: boolean
  /** Where a moving stop would land: before this stop, or after all of them if null. */
  landingBefore?: Stop | null | undefined
  /** Whether to scroll to where it would land. A pointer is there already. */
  isLandingFollowed?: boolean
  /** What stands beside the name of the day. */
  actions?: ReactNode
  /** What stands below the stops. */
  footer?: ReactNode
  children: (stop: Stop) => ReactNode
}

export function DayColumn({
  ref,
  day,
  number,
  isMoving = false,
  landingBefore,
  isLandingFollowed = false,
  actions,
  footer,
  children,
}: Props) {
  const headingId = useId()
  const landing = <LandingLine of="stop" isFollowed={isLandingFollowed} />
  return (
    <section
      ref={ref}
      aria-labelledby={headingId}
      data-day={idKey(day.id)}
      className={cn('w-72 shrink-0 rounded-xl', isMoving && 'opacity-50 ring-2 ring-ring')}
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
          <ul className="flex flex-col gap-2 empty:hidden">
            {day.stops.map((stop) => (
              <Fragment key={idKey(stop.id)}>
                {landingBefore === stop && landing}
                {children(stop)}
              </Fragment>
            ))}
            {landingBefore === null && landing}
          </ul>
          {footer}
        </CardContent>
      </Card>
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
