import type { Day, Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { Plus } from 'lucide-react'
import {
  Fragment,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { formatDay } from '@/dates'
import { MAX_TITLE_LENGTH } from '@/limits'

interface Props {
  day: Day
  number: number
  /** Whether the trip can have more stops. */
  canAddStop: boolean
  /** Where a moving stop would land: before this stop, or after all of them if null. */
  landingBefore: Stop | null | undefined
  /** Whether to scroll to where it would land. A pointer is there already. */
  isLandingFollowed: boolean
  onAddStop: (name: string) => void
  children: (stop: Stop) => ReactNode
}

export function DayColumn({
  day,
  number,
  canAddStop,
  landingBefore,
  isLandingFollowed,
  onAddStop,
  children,
}: Props) {
  const headingId = useId()
  const [name, setName] = useState('')

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    if (!name.trim()) return
    onAddStop(name.trim())
    setName('')
  }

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
          <form onSubmit={onSubmit} className="flex gap-2">
            <Input
              aria-label={`New stop on day ${number}`}
              placeholder="Add a stop"
              value={name}
              maxLength={MAX_TITLE_LENGTH}
              disabled={!canAddStop}
              onChange={(event) => setName(event.target.value)}
            />
            <Button
              type="submit"
              size="icon"
              variant="outline"
              disabled={!canAddStop}
              aria-label={`Add stop to day ${number}`}
            >
              <Plus />
            </Button>
          </form>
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
