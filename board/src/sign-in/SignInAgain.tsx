import { useState } from 'react'
import type { User } from '@/api'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { readAskedCode } from '@/sign-in/askedCode'
import { SignIn } from '@/sign-in/SignIn'

/** Asks someone whose session has expired to sign in, next to the trips that they still have. */
export function SignInAgain({
  user,
  onSignedIn,
}: {
  user: User
  onSignedIn: (user: User) => void
}) {
  const [isOpen, setIsOpen] = useState(() => readAskedCode() !== null)
  return (
    <>
      <Alert>
        <AlertTitle>Your sign-in has expired.</AlertTitle>
        <AlertDescription>
          The trips in this browser are still here, and you can change them. Sign in to send your
          changes and see those of others.
        </AlertDescription>
        {!isOpen && (
          <AlertAction>
            <Button size="xs" variant="outline" onClick={() => setIsOpen(true)}>
              Sign in
            </Button>
          </AlertAction>
        )}
      </Alert>
      {isOpen && (
        <div className="w-full max-w-2xl">
          <SignIn email={user.email} onSignedIn={onSignedIn} />
        </div>
      )}
    </>
  )
}
