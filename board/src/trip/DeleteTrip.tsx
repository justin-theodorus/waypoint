import { useState } from 'react'
import { ApiError } from '@/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'

interface Props {
  tripName: string
  /** Throws an ApiError that this can show. */
  onDelete: () => Promise<void>
}

/** Deletes a trip for everyone, after asking. */
export function DeleteTrip({ tripName, onDelete }: Props) {
  const [isOpen, setIsOpen] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function onOpenChange(open: boolean) {
    setError(null)
    setIsOpen(open)
  }

  async function run() {
    setError(null)
    setIsBusy(true)
    try {
      await onDelete()
    } catch (cause) {
      if (!(cause instanceof ApiError)) throw cause
      setError(cause.message)
    } finally {
      setIsBusy(false)
    }
  }

  return (
    <AlertDialog open={isOpen} onOpenChange={onOpenChange}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive" className="ml-auto">
          Delete trip
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Delete {tripName}?</AlertDialogTitle>
          <AlertDialogDescription>
            It disappears for everyone on the trip, and nobody can bring it back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FieldError>{error}</FieldError>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isBusy}
            onClick={(event) => {
              // It stays open until the trip is gone, to say if that did not work.
              event.preventDefault()
              void run()
            }}
          >
            Delete trip
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
