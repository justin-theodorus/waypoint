import type { SyntheticEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MAX_TITLE_LENGTH } from '@/limits'
import { EditorDialog } from '@/trip/EditorDialog'
import { useDraft } from '@/trip/useDraft'

interface Props {
  canAddStop: boolean
  /** Returns whether it was saved. */
  onSave: (name: string) => Promise<boolean>
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}

const UNNAMED = { name: null }

/** Asks for the name of the stop that a dropped pin becomes. */
export function NameStop({ canAddStop, onSave, onClose, onCloseAutoFocus }: Props) {
  const { id, field, run, hasFailed } = useDraft<'name'>(UNNAMED)
  const name = field('name')

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    void run(() => onSave(name.value.trim()))
  }

  return (
    <EditorDialog
      title="Name this stop"
      description="Name the stop at the place where you dropped the pin."
      // The pin would be lost, for example by a double click on the map.
      hasTyped
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <form onSubmit={onSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={name.id}>Name</FieldLabel>
            <Input
              {...name}
              required
              pattern=".*\S.*"
              title="Not only spaces"
              maxLength={MAX_TITLE_LENGTH}
              aria-describedby={`${id}-place`}
            />
            <FieldDescription id={`${id}-place`}>It is added to Ideas.</FieldDescription>
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={!canAddStop}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </FieldGroup>
      </form>
    </EditorDialog>
  )
}
