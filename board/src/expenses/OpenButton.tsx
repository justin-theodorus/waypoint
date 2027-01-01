import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'

interface Props {
  /** Whether this has just come back. It takes the focus unless the user has gone elsewhere. */
  isRestored: boolean
  onRestoredFocus: () => void
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void
  children: ReactNode
}

/** The name of something in a list, which opens its editor. */
export function OpenButton({ isRestored, onRestoredFocus, onOpen, children }: Props) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!isRestored) return
    if (document.activeElement === document.body) button.current?.focus()
    onRestoredFocus()
  }, [isRestored, onRestoredFocus])
  return (
    <Button
      ref={button}
      variant="link"
      className="h-auto min-h-8 max-w-full justify-start px-0 py-1 text-left leading-snug whitespace-normal"
      onClick={onOpen}
    >
      <span className="min-w-0 break-words">{children}</span>
    </Button>
  )
}
