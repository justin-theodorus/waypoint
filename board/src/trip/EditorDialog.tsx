import type { ReactNode } from 'react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface Props {
  title: string
  /** For screen readers only. */
  description: string
  /** Whether something would be lost by closing it, so that a click outside does not. */
  hasTyped: boolean
  /** Whether the last change made in it could not be saved. */
  hasFailed: boolean
  onClose: () => void
  /** Called when it is time to give the focus back. */
  onCloseAutoFocus: (event: Event) => void
  children: ReactNode
}

export function EditorDialog({
  title,
  description,
  hasTyped,
  hasFailed,
  onClose,
  onCloseAutoFocus,
  children,
}: Props) {
  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        onInteractOutside={(event) => {
          if (hasTyped) event.preventDefault()
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug break-words">{title}</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        {hasFailed && (
          <Alert variant="destructive">
            <AlertTitle>This could not be saved in this browser. Try again.</AlertTitle>
          </Alert>
        )}
        {children}
      </DialogContent>
    </Dialog>
  )
}
