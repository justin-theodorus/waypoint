import { LogOut } from 'lucide-react'
import { useRef, useState } from 'react'
import type { User } from '@/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { explainFailure, signOut } from '@/sign-in/signingOut'

/** Signs the user out, and asks before that only if changes would be lost. */
export function SignOut({ user }: { user: User }) {
  const button = useRef<HTMLButtonElement>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const [lossCount, setLossCount] = useState(0)
  const [error, setError] = useState<string | null>(null)

  async function run(agreedCount: number) {
    if (isBusy) return
    setIsBusy(true)
    setError(null)
    setLossCount(agreedCount)
    try {
      const countToAskAbout = await signOut(user, agreedCount)
      // It stays busy for the moment until the page is loaded again.
      if (countToAskAbout === null) return
      setLossCount(countToAskAbout)
    } catch (cause) {
      console.error('Signing out failed', cause)
      setError(explainFailure(cause))
    }
    setIsOpen(true)
    setIsBusy(false)
  }

  return (
    <>
      <Button ref={button} variant="outline" onClick={() => void run(0)}>
        <LogOut />
        Sign out
      </Button>
      <AlertDialog open={isOpen} onOpenChange={(open) => !isBusy && setIsOpen(open)}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            button.current?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {lossCount > 0 ? 'Sign out and lose changes?' : 'You are not signed out yet'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {lossCount > 0
                ? `You made changes to ${lossCount === 1 ? '1 trip' : `${lossCount} trips`} that were not sent or not accepted. They are only in this browser, and will be lost if you sign out.`
                : 'Signing out ends your session and deletes your trips from this browser.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <FieldError>{error}</FieldError>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={lossCount > 0 ? 'destructive' : 'default'}
              disabled={isBusy}
              onClick={(event) => {
                // It stays open until the page is loaded again, to say if that did not work.
                event.preventDefault()
                void run(lossCount)
              }}
            >
              Sign out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
