import type { Stop, StopField } from '@waypoint/core'
import { type SyntheticEvent, useRef, useState } from 'react'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { MAX_LINK_LENGTH, MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from '@/limits'
import { EditorDialog } from '@/trip/EditorDialog'
import { completeLink } from '@/trip/links'
import type { FieldChange } from '@/trip/stopChanges'
import { stopName } from '@/trip/stopName'
import { useDraft } from '@/trip/useDraft'

interface Props {
  stop: Stop
  /** Whether someone deleted the stop since it was opened. */
  isDeleted: boolean
  /** Whether the trip has room for the stop to come back. */
  canRestore: boolean
  /** Each returns whether it was saved. The editor stays open if not, to keep what was typed. */
  onSave: (changes: readonly FieldChange[]) => Promise<boolean>
  onDelete: () => Promise<boolean>
  onRestore: () => Promise<boolean>
  onClose: () => void
  /** Called when the editor gives the focus back. */
  onCloseAutoFocus: (event: Event) => void
}

const NOTES_LEFT_WARNING = 500
const FIELDS = ['name', 'time', 'notes', 'link'] as const satisfies readonly StopField[]

/** Edits the details of a stop. */
export function StopEditor({
  stop,
  isDeleted,
  canRestore,
  onSave,
  onDelete,
  onRestore,
  onClose,
  onCloseAutoFocus,
}: Props) {
  const { id, typed, field, run, hasFailed, hasTyped } = useDraft<StopField>(stop)
  const [isLinkWrong, setIsLinkWrong] = useState(false)
  const linkInput = useRef<HTMLInputElement>(null)

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    const link = typed.link?.trim()
    if (link && !completeLink(link)) {
      setIsLinkWrong(true)
      linkInput.current?.focus()
      return
    }
    const changes = FIELDS.flatMap((name) => {
      const text = typed[name]?.trim()
      if (text === undefined) return []
      const value = (name === 'link' ? completeLink(text) : text) || null
      return value === stop[name] ? [] : [{ field: name, value }]
    })
    void run(() => onSave(changes))
  }

  const notesLeft = MAX_NOTES_LENGTH - field('notes').value.length
  return (
    <EditorDialog
      title={stopName(stop)}
      description="Change the details of this stop."
      hasTyped={hasTyped}
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {isDeleted && (
        <Alert>
          <AlertTitle>Someone deleted this stop.</AlertTitle>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              disabled={!canRestore}
              onClick={() => void run(onRestore)}
            >
              Restore
            </Button>
          </AlertAction>
        </Alert>
      )}
      <form onSubmit={onSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
            <Input
              {...field('name')}
              required
              pattern=".*\S.*"
              title="Not only spaces"
              maxLength={MAX_TITLE_LENGTH}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-time`}>Time</FieldLabel>
            <Input {...field('time')} type="time" />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-notes`}>Notes</FieldLabel>
            <Textarea
              {...field('notes')}
              className="max-h-60"
              maxLength={MAX_NOTES_LENGTH}
              aria-describedby={`${id}-notes-limit`}
            />
            <FieldDescription id={`${id}-notes-limit`}>{explainNotes(notesLeft)}</FieldDescription>
          </Field>
          <Field data-invalid={isLinkWrong}>
            <FieldLabel htmlFor={`${id}-link`}>Link</FieldLabel>
            <Input
              {...field('link')}
              ref={linkInput}
              onChange={(event) => {
                setIsLinkWrong(false)
                field('link').onChange(event)
              }}
              inputMode="url"
              autoCapitalize="none"
              placeholder="example.com"
              aria-invalid={isLinkWrong}
              aria-describedby={isLinkWrong ? `${id}-link-error` : undefined}
            />
            {isLinkWrong && (
              <FieldError id={`${id}-link-error`}>
                Enter a web address of up to {MAX_LINK_LENGTH.toLocaleString('en')} characters, such
                as example.com/tickets.
              </FieldError>
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={isDeleted}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="ml-auto"
              disabled={isDeleted}
              onClick={() => void run(onDelete)}
            >
              Delete stop
            </Button>
          </div>
        </FieldGroup>
      </form>
    </EditorDialog>
  )
}

function explainNotes(left: number): string {
  const limit = MAX_NOTES_LENGTH.toLocaleString('en')
  if (left <= 0) return `You have reached the limit of ${limit} characters. Nothing more fits.`
  if (left <= NOTES_LEFT_WARNING) return `${left} of ${limit} characters left.`
  return `Up to ${limit} characters.`
}
