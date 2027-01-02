import { useEffect, useRef, useState } from 'react'
import type { User } from '@/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { nameFromEmail, readDisplayName } from '@/trips/readDisplayName'
import { useSubmit } from '@/useSubmit'

interface Props {
  user: User
  /** Throws an ApiError that the form can show. */
  onRename: (name: string | null) => Promise<void>
}

/** What others call the user on every trip, and a way to change it. */
export function DisplayName({ user, onRename }: Props) {
  const [isOpen, setIsOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  // The form had the focus, and is gone.
  useEffect(() => {
    if (wasOpen.current && !isOpen) button.current?.focus()
    wasOpen.current = isOpen
  }, [isOpen])

  if (isOpen) {
    return <DisplayNameForm user={user} onRename={onRename} onClose={() => setIsOpen(false)} />
  }
  return (
    <div className="flex items-center justify-between gap-4">
      <p id="name-now" className="min-w-0 text-sm break-words text-muted-foreground">
        Others see you as{' '}
        <bdi className="font-medium text-foreground">
          {user.display_name ?? nameFromEmail(user)}
        </bdi>
      </p>
      <Button
        ref={button}
        variant="outline"
        aria-describedby="name-now"
        onClick={() => setIsOpen(true)}
      >
        Change name
      </Button>
    </div>
  )
}

function DisplayNameForm({ user, onRename, onClose }: Props & { onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const { error, isBusy, onSubmit } = useSubmit(async (field) => {
    await onRename(readDisplayName(field('display_name')))
    onClose()
  })

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  return (
    <Card>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="display_name">Name that others see</FieldLabel>
              <Input
                ref={input}
                id="display_name"
                name="display_name"
                autoComplete="name"
                dir="auto"
                defaultValue={user.display_name}
                aria-describedby="display_name-help"
              />
              <FieldDescription id="display_name-help" className="break-words">
                It is the same on all your trips. Leave it empty to be shown as{' '}
                <bdi>{nameFromEmail(user)}</bdi>.
              </FieldDescription>
            </Field>
            <FieldError>{error}</FieldError>
            <div className="flex gap-2">
              <Button type="submit" disabled={isBusy}>
                Save
              </Button>
              <Button type="button" variant="ghost" disabled={isBusy} onClick={onClose}>
                Cancel
              </Button>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
