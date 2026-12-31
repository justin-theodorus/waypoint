import { useDraggable } from '@dnd-kit/react'
import type { Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { cn } from 'cn'
import { ExternalLink, GripVertical } from 'lucide-react'
import { useCallback, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { stopName } from '@/trip/stopName'

interface Props {
  stop: Stop
  isMoving: boolean
  /** The ID of the text that says how to move a stop. */
  moveHelpId: string
  /** Whether to focus the stop now, because it was just moved or restored here. */
  hasFocusRequest: boolean
  onFocused: () => void
  onOpen: () => void
  onLift: () => void
}

export function StopCard({
  stop,
  isMoving,
  moveHelpId,
  hasFocusRequest,
  onFocused,
  onOpen,
  onLift,
}: Props) {
  const { ref, handleRef } = useDraggable({ id: idKey(stop.id) })
  const handle = useRef<HTMLButtonElement>(null)

  // A new callback on every render would make the library let go of the handle during a drag.
  const setHandle = useCallback(
    (element: HTMLButtonElement | null) => {
      handle.current = element
      handleRef(element)
    },
    [handleRef],
  )

  useEffect(() => {
    if (!hasFocusRequest) return
    handle.current?.focus()
    onFocused()
  }, [hasFocusRequest, onFocused])

  return (
    <li
      ref={ref}
      data-stop={idKey(stop.id)}
      className={cn(
        'flex items-start gap-1 rounded-lg border bg-card p-1 text-sm',
        isMoving && 'opacity-50 ring-2 ring-ring',
      )}
    >
      <Button
        ref={setHandle}
        variant="ghost"
        size="icon"
        aria-label={`Move ${stopName(stop)}`}
        aria-describedby={moveHelpId}
        className="cursor-grab touch-none text-muted-foreground"
        onKeyDown={(event) => {
          if (event.key !== ' ' && event.key !== 'Enter') return
          event.preventDefault()
          if (!event.repeat) onLift()
        }}
      >
        <GripVertical />
      </Button>
      <StopDetails stop={stop} onOpen={onOpen} />
    </li>
  )
}

/** The stop under the pointer during a drag. */
export function DraggedStop({ stop }: { stop: Stop }) {
  return (
    <div className="flex w-64 cursor-grabbing items-start gap-1 rounded-lg border bg-card p-1 text-sm shadow-lg">
      <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground">
        <GripVertical className="size-4" />
      </span>
      <span className="min-w-0 py-1.5 font-medium break-words">{stopName(stop)}</span>
    </div>
  )
}

function StopDetails({ stop, onOpen }: { stop: Stop; onOpen: () => void }) {
  return (
    <div className="flex min-w-0 grow flex-col items-start gap-1 pr-2 pb-1">
      <Button
        variant="link"
        className="h-auto min-h-8 w-full justify-start px-0 py-1.5 text-left leading-snug whitespace-normal"
        onClick={onOpen}
      >
        <span className="min-w-0 break-words">{stopName(stop)}</span>
      </Button>
      {stop.time && <p className="text-muted-foreground">{stop.time}</p>}
      {stop.notes && (
        <p className="line-clamp-3 w-full break-words whitespace-pre-line text-muted-foreground">
          {stop.notes}
        </p>
      )}
      {stop.link && (
        <a
          href={stop.link}
          target="_blank"
          rel="noreferrer"
          className="flex max-w-full items-center gap-1 underline underline-offset-4"
        >
          <ExternalLink className="size-3.5 shrink-0" />
          <span className="truncate">{stop.link.replace(/^https?:\/\//, '')}</span>
        </a>
      )}
    </div>
  )
}
