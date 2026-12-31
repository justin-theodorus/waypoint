import { useDraggable } from '@dnd-kit/react'
import type { Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { cn } from 'cn'
import { ExternalLink, GripVertical } from 'lucide-react'
import { type RefObject, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { linkSite } from '@/trip/links'
import { MoveHandle, type MoveHandleProps } from '@/trip/MoveHandle'
import { NEAREST, type ShowProps } from '@/trip/showing'
import { stopName } from '@/trip/stopName'

const CARD = 'flex items-start gap-1 rounded-lg border bg-card p-1 text-sm'

interface Props extends MoveHandleProps, ShowProps {
  stop: Stop
  /** Whether it is on a day. Stops in Ideas cannot be moved yet. */
  canMove: boolean
  isMoving: boolean
  onOpen: () => void
}

export function StopCard(props: Props) {
  const { stop, canMove, isMoving, showRequest, onShown, onOpen, ...handleProps } = props
  const { ref, handleRef } = useDraggable({ id: idKey(stop.id), disabled: !canMove })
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
      className={cn(CARD, !canMove && 'pl-3', isMoving && 'opacity-50 ring-2 ring-ring')}
    >
      {canMove && (
        <MoveHandle
          name={stopName(stop)}
          buttonRef={handle}
          handleRef={handleRef}
          {...handleProps}
        />
      )}
      <StopDetails stop={stop} name={name} onOpen={onOpen} />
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
