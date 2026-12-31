import type { Stop, StopField } from '@waypoint/core'
import { type SyntheticEvent, useId, useRef, useState } from 'react'
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { MAX_LINK_LENGTH, MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from '@/limits'
import { completeLink } from '@/trip/links'
import { stopName } from '@/trip/stopName'

export type StopChanges = Partial<Record<StopField, string | null>>

interface Props {
  stop: Stop
  /** Whether someone deleted the stop since it was opened. */
  isDeleted: boolean
  onSave: (changes: StopChanges) => void
  onDelete: () => void
  onRestore: () => void
  onClose: () => void
  /** Called when the editor gives the focus back. */
  onCloseAutoFocus: (event: Event) => void
}

const NOTES_LEFT_WARNING = 500

/** Edits the details of a stop. A field shows what others make of it until it is changed here. */
export function StopEditor({
  stop,
  isDeleted,
  onSave,
  onDelete,
  onRestore,
  onClose,
  onCloseAutoFocus,
}: Props) {
  const id = useId()
  const [typed, setTyped] = useState<Partial<Record<StopField, string>>>({})
  const [isLinkWrong, setIsLinkWrong] = useState(false)
  const linkInput = useRef<HTMLInputElement>(null)
  const hasTyped = Object.keys(typed).length > 0

  const field = (name: StopField) => ({
    id: `${id}-${name}`,
    value: typed[name] ?? stop[name] ?? '',
    onChange: (event: { target: { value: string } }) =>
      setTyped({ ...typed, [name]: event.target.value }),
  })

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    const changes: StopChanges = {}
    for (const name of ['name', 'time', 'notes', 'link'] as const) {
      const text = typed[name]?.trim()
      if (text === undefined) continue
      const value = name === 'link' && text ? completeLink(text) : text || null
      if (text && value === null) {
        setIsLinkWrong(true)
        linkInput.current?.focus()
        return
      }
      if (value !== stop[name]) changes[name] = value
    }
    onSave(changes)
  }

  const notesLeft = MAX_NOTES_LENGTH - field('notes').value.length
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
          <DialogTitle className="pr-8 leading-snug break-words">{stopName(stop)}</DialogTitle>
          <DialogDescription className="sr-only">
            Change the details of this stop.
          </DialogDescription>
        </DialogHeader>
        {isDeleted && (
          <Alert>
            <AlertTitle>Someone deleted this stop.</AlertTitle>
            <AlertAction>
              <Button size="xs" variant="outline" onClick={onRestore}>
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
              <FieldDescription id={`${id}-notes-limit`}>
                {explainNotes(notesLeft)}
              </FieldDescription>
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
                maxLength={MAX_LINK_LENGTH}
                aria-invalid={isLinkWrong}
                aria-describedby={isLinkWrong ? `${id}-link-error` : undefined}
              />
              {isLinkWrong && (
                <FieldError id={`${id}-link-error`}>
                  Enter a web address, such as example.com/tickets.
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
                onClick={onDelete}
              >
                Delete stop
              </Button>
            </div>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function explainNotes(left: number): string {
  const limit = MAX_NOTES_LENGTH.toLocaleString('en')
  if (left <= 0) return `You have reached the limit of ${limit} characters. Nothing more fits.`
  if (left <= NOTES_LEFT_WARNING) return `${left} of ${limit} characters left.`
  return `Up to ${limit} characters.`
}
