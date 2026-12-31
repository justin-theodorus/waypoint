import { useEffect, useRef } from 'react'
import { enterCode, type User } from '@/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useSubmit } from '@/useSubmit'

interface Props {
  email: string
  challenge: string
  onSignedIn: (user: User) => void
  onStartAgain: () => void
}

export function CodeForm({ email, challenge, onSignedIn, onStartAgain }: Props) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const { error, isBusy, onSubmit } = useSubmit(async (field) => {
    const code = field('code').replaceAll(/\D/g, '')
    onSignedIn(await enterCode(challenge, code))
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>Check your email</CardTitle>
        <CardDescription>
          Type the code we sent to {email}. It works for a few minutes.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field data-invalid={error !== null}>
              <FieldLabel htmlFor="code">Code</FieldLabel>
              <Input
                ref={input}
                id="code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                aria-invalid={error !== null}
              />
              <FieldError>{error}</FieldError>
            </Field>
            <Button type="submit" disabled={isBusy}>
              Sign in
            </Button>
            <Button type="button" variant="ghost" onClick={onStartAgain}>
              Change email or get a new code
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
