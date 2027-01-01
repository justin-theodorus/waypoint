import { X } from 'lucide-react'
import { type RefObject, useId } from 'react'
import { Button } from '@/components/ui/button'

interface Props {
  /** What was deleted. */
  text: string
  canRestore: boolean
  undoButton: RefObject<HTMLButtonElement | null>
  onUndo: () => void
  onDismiss: () => void
}

/** Says that something was deleted but not erased, and offers to undo that. */
export function DeletedNotice({ text, canRestore, undoButton, onUndo, onDismiss }: Props) {
  const textId = useId()
  return (
    <span className="pointer-events-auto flex max-w-full items-center gap-2 rounded-lg border bg-popover p-2 pl-3 text-sm text-popover-foreground shadow-lg">
      <span id={textId} className="flex min-w-0 flex-col">
        <span className="line-clamp-2 break-words">{text}</span>
        <span className="text-muted-foreground">Stays in the history for everyone.</span>
      </span>
      <Button
        ref={undoButton}
        size="sm"
        variant="outline"
        // It takes the focus while the closing dialog still hides the text from screen readers.
        aria-describedby={textId}
        disabled={!canRestore}
        onClick={onUndo}
      >
        Undo
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}>
        <X />
      </Button>
    </span>
  )
}
