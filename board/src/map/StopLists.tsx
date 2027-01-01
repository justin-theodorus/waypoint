import type { Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { type ReactNode, useId } from 'react'
import { Button } from '@/components/ui/button'
import { isLocated } from '@/map/location'
import type { ListedStop } from '@/map/listedStops'
import { stopName } from '@/trip/stopName'

interface Props {
  stops: readonly ListedStop[]
  onOpen: (stop: Stop, button: HTMLElement) => void
  /** Null for who may not place a stop on the map. */
  onPlace: ((stop: Stop) => void) | null
  canPlace: boolean
}

/** Every stop by name, those on the map and those without a location. */
export function StopLists({ stops, onOpen, onPlace, canPlace }: Props) {
  const located = stops.filter(({ stop }) => isLocated(stop))
  const others = stops.filter(({ stop }) => !isLocated(stop))
  return (
    <div className="flex flex-col gap-4">
      <StopNames title="On the map" stops={located} whenEmpty="No stop has a location yet.">
        {(stop) => (
          <Button
            variant="link"
            className="h-auto min-h-8 min-w-0 shrink px-0 text-left whitespace-normal"
            onClick={(event) => onOpen(stop, event.currentTarget)}
          >
            <span className="min-w-0 break-words">{stopName(stop)}</span>
          </Button>
        )}
      </StopNames>
      {others.length > 0 && (
        <StopNames
          title="Not on the map"
          stops={others}
          renderAction={(stop) =>
            onPlace && (
              <Button
                size="sm"
                variant="outline"
                disabled={!canPlace}
                aria-label={`Place ${stopName(stop)} on the map`}
                onClick={() => onPlace(stop)}
              >
                Place
              </Button>
            )
          }
        >
          {(stop) => <span className="min-w-0 break-words">{stopName(stop)}</span>}
        </StopNames>
      )}
    </div>
  )
}

interface NamesProps {
  title: string
  stops: readonly ListedStop[]
  whenEmpty?: string
  renderAction?: (stop: Stop) => ReactNode
  /** Shows the name of a stop. */
  children: (stop: Stop) => ReactNode
}

function StopNames({ title, stops, whenEmpty, renderAction, children }: NamesProps) {
  const headingId = useId()
  return (
    <section className="flex flex-col gap-1">
      <h3 id={headingId} className="font-medium">
        {title}
      </h3>
      {stops.length === 0 && <p className="text-muted-foreground">{whenEmpty}</p>}
      <ul aria-labelledby={headingId} className="flex flex-col empty:hidden">
        {stops.map(({ stop, where }) => (
          <li key={idKey(stop.id)} className="flex min-h-9 items-center gap-2">
            {children(stop)}
            <span className="ml-auto shrink-0 text-muted-foreground">{where}</span>
            {renderAction?.(stop)}
          </li>
        ))}
      </ul>
    </section>
  )
}
