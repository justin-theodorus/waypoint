import type { Stop } from '@waypoint/core'
import { type ReactNode, useId } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

interface Props {
  stops: readonly Stop[]
  children: (stop: Stop) => ReactNode
}

/** The stops that are not on a day, also those of deleted days. */
export function IdeasColumn({ stops, children }: Props) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="w-72 shrink-0">
      <Card>
        <CardHeader>
          <CardTitle>
            <h3 id={headingId}>Ideas</h3>
          </CardTitle>
          <CardDescription>
            {stops.length > 0 ? 'Not on a day yet' : 'Stops that are not on a day show here.'}
          </CardDescription>
        </CardHeader>
        {stops.length > 0 && (
          <CardContent>
            <ul className="flex flex-col gap-2">{stops.map(children)}</ul>
          </CardContent>
        )}
      </Card>
    </section>
  )
}
