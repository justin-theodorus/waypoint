import { useDraggable } from '@dnd-kit/react'
import type { Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { cn } from 'cn'
import { ExternalLink, GripVertical } from 'lucide-react'
import { type ReactNode, type RefObject, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { PeopleOn } from '@/presence/PeopleOn'
import { linkSite } from '@/trip/links'
import { MoveHandle, type MoveHandleProps } from '@/trip/MoveHandle'
import { NEAREST, type ShowProps } from '@/trip/showing'
import { stopName } from '@/trip/stopName'

const CARD = 'relative flex items-start gap-1 rounded-lg border bg-card p-1 text-sm'

interface Props extends MoveHandleProps, ShowProps {
  stop: Stop
  isMoving: boolean
  /** What stands below the details. */
  votes: ReactNode
  onOpen: () => void
}

export function StopCard(props: Props) {
  const { stop, isMoving, votes, showRequest, onShown, onOpen, ...handleProps } = props
  const { ref, handleRef } = useDraggable({ id: idKey(stop.id) })
  const handle = useRef<HTMLButtonElement>(null)
  const name = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!showRequest) return
    const parts = { handle, name }
    if (showRequest.focus) parts[showRequest.focus].current?.focus()
    name.current?.closest('li')?.scrollIntoView(NEAREST)
    onShown()
  }, [showRequest, onShown])

  return (
    <li
      ref={ref}
      data-stop={idKey(stop.id)}
      className={cn(CARD, isMoving && 'opacity-50 ring-2 ring-ring')}
    >
      <MoveHandle name={stopName(stop)} buttonRef={handle} handleRef={handleRef} {...handleProps} />
      <StopDetails stop={stop} name={name} votes={votes} onOpen={onOpen} />
      <PeopleOn target={{ type: 'stop', id: stop.id }} />
    </li>
  )
}

/** Shows all of a stop, because a viewer has no editor to open for the rest. */
export function ReadOnlyStopCard({ stop, votes }: { stop: Stop; votes: ReactNode }) {
  return (
    <li data-stop={idKey(stop.id)} className={cn(CARD, 'pl-3')}>
      <StopDetails stop={stop} votes={votes} />
      <PeopleOn target={{ type: 'stop', id: stop.id }} />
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
  votes: ReactNode
  name?: RefObject<HTMLButtonElement | null>
  /** Without it, the stop cannot be opened. */
  onOpen?: () => void
}

function StopDetails({ stop, votes, name, onOpen }: DetailsProps) {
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
      <StopFacts stop={stop} areNotesCut={onOpen !== undefined} />
      {votes}
    </div>
  )
}

/** What is known about a stop besides its name. */
export function StopFacts({ stop, areNotesCut = false }: { stop: Stop; areNotesCut?: boolean }) {
  return (
    <>
      {stop.time && <p className="text-muted-foreground">{stop.time}</p>}
      {stop.notes && (
        <p
          className={cn(
            'w-full break-words whitespace-pre-line text-muted-foreground',
            areNotesCut && 'line-clamp-3',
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
    </>
  )
}
