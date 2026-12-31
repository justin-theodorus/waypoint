import { type ComponentProps, type ReactNode, useId } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { StopList } from '@/trip/StopList'

interface Props extends ComponentProps<typeof StopList> {
  /** What stands below the stops. */
  footer?: ReactNode
}

/** The stops that are not on a day, also those of deleted days. */
export function IdeasColumn({ footer, ...list }: Props) {
  const headingId = useId()
  const hasStops = list.stops.length > 0
  return (
    <section aria-labelledby={headingId} data-ideas className="w-72 shrink-0">
      <Card>
        <CardHeader>
          <CardTitle>
            <h3 id={headingId}>Ideas</h3>
          </CardTitle>
          <CardDescription>
            {hasStops ? 'Not on a day yet' : 'Stops that are not on a day show here.'}
          </CardDescription>
        </CardHeader>
        {(hasStops || footer) && (
          <CardContent className="flex flex-col gap-3">
            <StopList {...list} />
            {footer}
          </CardContent>
        )}
      </Card>
    </section>
  )
}
