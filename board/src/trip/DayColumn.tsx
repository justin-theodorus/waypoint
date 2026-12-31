import type { Day } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { Plus } from 'lucide-react'
import { type SyntheticEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { formatDay } from '@/dates'
import { MAX_TITLE_LENGTH } from '@/limits'

interface Props {
  day: Day
  number: number
  onAddStop: (name: string) => void
}

export function DayColumn({ day, number, onAddStop }: Props) {
  const headingId = useId()
  const [name, setName] = useState('')

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    if (!name.trim()) return
    onAddStop(name.trim())
    setName('')
  }

  return (
    <section aria-labelledby={headingId} className="w-72 shrink-0">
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
              <li key={idKey(stop.id)} className="rounded-lg border px-3 py-2 text-sm break-words">
                {stop.name ?? 'Unnamed stop'}
              </li>
            ))}
          </ul>
          <form onSubmit={onSubmit} className="flex gap-2">
            <Input
              aria-label={`New stop on day ${number}`}
              placeholder="Add a stop"
              value={name}
              maxLength={MAX_TITLE_LENGTH}
              onChange={(event) => setName(event.target.value)}
            />
            <Button
              type="submit"
              size="icon"
              variant="outline"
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
