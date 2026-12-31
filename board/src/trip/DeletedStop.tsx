import type { Stop } from '@waypoint/core'
import { X } from 'lucide-react'
import type { RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { stopName } from '@/trip/stopName'

interface Props {
  stop: Stop
  canRestore: boolean
  undoButton: RefObject<HTMLButtonElement | null>
  onUndo: () => void
  onDismiss: () => void
}

/** Says that a stop was deleted, and offers to undo that. */
export function DeletedStop({ stop, canRestore, undoButton, onUndo, onDismiss }: Props) {
  return (
    <span className="pointer-events-auto flex max-w-full items-center gap-2 rounded-lg border bg-popover p-2 pl-3 text-sm text-popover-foreground shadow-lg">
      <span className="truncate">Deleted {stopName(stop)}</span>
      <Button ref={undoButton} size="sm" variant="outline" disabled={!canRestore} onClick={onUndo}>
        Undo
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}>
        <X />
      </Button>
    </span>
  )
}
