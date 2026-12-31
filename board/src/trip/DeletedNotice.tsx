import { X } from 'lucide-react'
import type { RefObject } from 'react'
import { Button } from '@/components/ui/button'

interface Props {
  /** What was deleted. */
  text: string
  canRestore: boolean
  undoButton: RefObject<HTMLButtonElement | null>
  onUndo: () => void
  onDismiss: () => void
}

/** Says that something was deleted, and offers to undo that. */
export function DeletedNotice({ text, canRestore, undoButton, onUndo, onDismiss }: Props) {
  return (
    <span className="pointer-events-auto flex max-w-full items-center gap-2 rounded-lg border bg-popover p-2 pl-3 text-sm text-popover-foreground shadow-lg">
      <span className="line-clamp-2 min-w-0 break-words">{text}</span>
      <Button ref={undoButton} size="sm" variant="outline" disabled={!canRestore} onClick={onUndo}>
        Undo
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}>
        <X />
      </Button>
    </span>
  )
}
