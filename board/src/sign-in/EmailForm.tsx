import { askForCode } from '@/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { hasSignedOut } from '@/sign-in/signingOut'
import { useSubmit } from '@/useSubmit'

interface Props {
  initialEmail: string
  onSent: (email: string, challenge: string) => void
}

export function EmailForm({ initialEmail, onSent }: Props) {
  const { error, isBusy, onSubmit } = useSubmit(async (field) => {
    const email = field('email').trim()
    const { challenge } = await askForCode(email)
    // A page that slept while someone signed out must not save their address.
    if (!(await hasSignedOut())) onSent(email, challenge)
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in</CardTitle>
        <CardDescription>We send a code to your email. You need no password.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                defaultValue={initialEmail}
              />
              <FieldError>{error}</FieldError>
            </Field>
            <Button type="submit" disabled={isBusy}>
              Send code
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
