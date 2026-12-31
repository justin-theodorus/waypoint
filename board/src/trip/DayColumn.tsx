import type { Day, Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { Fragment, type ReactNode, useEffect, useId, useRef } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatDay } from '@/dates'

interface Props {
  day: Day
  number: number
  /** Where a moving stop would land: before this stop, or after all of them if null. */
  landingBefore?: Stop | null | undefined
  /** Whether to scroll to where it would land. A pointer is there already. */
  isLandingFollowed?: boolean
  /** What stands below the stops. */
  footer?: ReactNode
  children: (stop: Stop) => ReactNode
}

export function DayColumn({
  day,
  number,
  landingBefore,
  isLandingFollowed = false,
  footer,
  children,
}: Props) {
  const headingId = useId()
  const landing = <LandingLine isFollowed={isLandingFollowed} />
  return (
    <section aria-labelledby={headingId} data-day={idKey(day.id)} className="w-72 shrink-0">
      <Card>
        <CardHeader>
          <CardTitle>
            <h3 id={headingId}>Day {number}</h3>
          </CardTitle>
          {day.date && <CardDescription>{formatDay(day.date)}</CardDescription>}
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

/** Marks where a moving stop would land, without moving the stops around it. */
function LandingLine({ isFollowed }: { isFollowed: boolean }) {
  const line = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (isFollowed) line.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [isFollowed])
  return (
    <li
      ref={line}
      aria-hidden
      data-testid="landing"
      className="-my-[5px] h-0.5 rounded-full bg-primary"
    />
  )
}
