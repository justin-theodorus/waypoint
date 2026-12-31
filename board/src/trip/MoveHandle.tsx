import { GripVertical } from 'lucide-react'
import { type RefObject, useCallback, useEffect } from 'react'
import { Button } from '@/components/ui/button'

export interface MoveHandleProps {
  /** The ID of the text that says how to move it. */
  moveHelpId: string
  /** Whether it was picked up without dragging it. */
  isLifted: boolean
  onLift: () => void
  onDrop: () => void
}

interface Props extends MoveHandleProps {
  /** What it moves. */
  name: string
  buttonRef: RefObject<HTMLButtonElement | null>
  /** Makes the button start a drag. */
  handleRef: (element: Element | null) => void
}

/** Moves a stop or a day, by dragging it or from the keyboard. */
export function MoveHandle({
  name,
  buttonRef,
  handleRef,
  moveHelpId,
  isLifted,
  onLift,
  onDrop,
}: Props) {
  // A new callback on every render would make the library let go of the handle during a drag.
  const setButton = useCallback(
    (element: HTMLButtonElement | null) => {
      buttonRef.current = element
      handleRef(element)
    },
    [buttonRef, handleRef],
  )

  // The handle is a new one when someone else moves the stop to another day.
  useEffect(() => {
    if (isLifted) buttonRef.current?.focus()
  }, [buttonRef, isLifted])

  return (
    <Button
      ref={setButton}
      variant="ghost"
      size="icon"
      aria-label={`Move ${name}`}
      aria-describedby={moveHelpId}
      aria-pressed={isLifted}
      data-lifted={isLifted || undefined}
      className="cursor-grab touch-none text-muted-foreground"
      onClick={isLifted ? onDrop : onLift}
      onKeyDown={(event) => {
        // Holding Enter must not pick it up and drop it by turns.
        if (event.repeat) event.preventDefault()
      }}
    >
      <GripVertical />
    </Button>
  )
}
