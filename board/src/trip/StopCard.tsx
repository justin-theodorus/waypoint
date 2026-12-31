import { useDraggable } from '@dnd-kit/react'
import type { Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { cn } from 'cn'
import { ExternalLink, GripVertical } from 'lucide-react'
import { type RefObject, useCallback, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { linkSite } from '@/trip/links'
import { stopName } from '@/trip/stopName'

const CARD = 'flex items-start gap-1 rounded-lg border bg-card p-1 text-sm'

export type StopPart = 'handle' | 'name'

interface Props {
  stop: Stop
  isMoving: boolean
  /** Whether it was picked up without dragging it. */
  isLifted: boolean
  /** The ID of the text that says how to move a stop. */
  moveHelpId: string
  /** What to focus now, if anything. */
  focusRequest: StopPart | null
  onFocused: () => void
  onOpen: () => void
  onLift: () => void
  onDrop: () => void
}

export function StopCard(props: Props) {
  const { stop, isMoving, isLifted, moveHelpId, focusRequest, onFocused } = props
  const { ref, handleRef } = useDraggable({ id: idKey(stop.id) })
  const handle = useRef<HTMLButtonElement>(null)
  const name = useRef<HTMLButtonElement>(null)
  // A new callback on every render would make the library let go of the handle during a drag.
  const setHandle = useCallback(
    (element: HTMLButtonElement | null) => {
      handle.current = element
      handleRef(element)
    },
    [handleRef],
  )

  useEffect(() => {
    if (!focusRequest) return
    const part = focusRequest === 'handle' ? handle : name
    part.current?.focus()
    onFocused()
  }, [focusRequest, onFocused])

  // The card is a new one when someone else moves the stop to another day.
  useEffect(() => {
    if (isLifted) handle.current?.focus()
  }, [isLifted])

  return (
    <li
      ref={ref}
      data-stop={idKey(stop.id)}
      className={cn(CARD, isMoving && 'opacity-50 ring-2 ring-ring')}
    >
      <Button
        ref={setHandle}
        variant="ghost"
        size="icon"
        aria-label={`Move ${stopName(stop)}`}
        aria-describedby={moveHelpId}
        aria-pressed={isLifted}
        data-lifted={isLifted || undefined}
        className="cursor-grab touch-none text-muted-foreground"
        onClick={isLifted ? props.onDrop : props.onLift}
        onKeyDown={(event) => {
          // Holding Enter must not pick it up and drop it by turns.
          if (event.repeat) event.preventDefault()
        }}
      >
        <GripVertical />
      </Button>
      <StopDetails stop={stop} name={name} onOpen={props.onOpen} />
    </li>
  )
}

/** Shows all of a stop, because a viewer has no editor to open for the rest. */
export function ReadOnlyStopCard({ stop }: { stop: Stop }) {
  return (
    <li className={cn(CARD, 'pl-3')}>
      <StopDetails stop={stop} />
    </li>
  )
}

/** The stop under the pointer during a drag. */
export function DraggedStop({ stop }: { stop: Stop }) {
  return (
    <div className={cn(CARD, 'w-64 cursor-grabbing shadow-lg')}>
      <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground">
        <GripVertical className="size-4" />
      </span>
      <span className="min-w-0 py-1.5 font-medium break-words">{stopName(stop)}</span>
    </div>
  )
}

interface DetailsProps {
  stop: Stop
  name?: RefObject<HTMLButtonElement | null>
  /** Without it, the stop cannot be opened. */
  onOpen?: () => void
}

function StopDetails({ stop, name, onOpen }: DetailsProps) {
  return (
    <div className="flex min-w-0 grow flex-col items-start gap-1 pr-2 pb-1">
      {onOpen ? (
        <Button
          ref={name}
          variant="link"
          className="h-auto min-h-8 w-full justify-start px-0 py-1.5 text-left leading-snug whitespace-normal"
          onClick={onOpen}
        >
          <span className="min-w-0 break-words">{stopName(stop)}</span>
        </Button>
      ) : (
        <p className="w-full py-1.5 leading-snug font-medium break-words">{stopName(stop)}</p>
      )}
      {stop.time && <p className="text-muted-foreground">{stop.time}</p>}
      {stop.notes && (
        <p
          className={cn(
            'w-full break-words whitespace-pre-line text-muted-foreground',
            onOpen && 'line-clamp-3',
          )}
        >
          {stop.notes}
        </p>
      )}
      {stop.link && (
        <Button asChild variant="link" size="sm" className="max-w-full px-0">
          <a href={stop.link} target="_blank" rel="noreferrer">
            <ExternalLink />
            <span className="truncate">{linkSite(stop.link)}</span>
          </a>
        </Button>
      )}
    </div>
  )
}
