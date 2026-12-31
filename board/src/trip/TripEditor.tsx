import type { Trip, TripField } from '@waypoint/core'
import type { SyntheticEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LAST_START_DATE, MAX_TITLE_LENGTH } from '@/limits'
import { DeleteTrip } from '@/trip/DeleteTrip'
import { EditorDialog } from '@/trip/EditorDialog'
import type { TripFieldChange } from '@/trip/tripChanges'
import { useDraft } from '@/trip/useDraft'

interface Props {
  trip: Trip
  /** Returns whether it was saved. The editor stays open if not, to keep what was typed. */
  onSave: (changes: readonly TripFieldChange[]) => Promise<boolean>
  /** Null if the user may not delete it. Throws an ApiError if it could not be deleted. */
  onDelete: (() => Promise<void>) | null
  onClose: () => void
  /** Called when it is time to give the focus back. */
  onCloseAutoFocus: () => void
}

const FIELDS = ['name', 'destination', 'start_date'] as const satisfies readonly TripField[]

/** Edits the name, the destination and the start date of a trip. */
export function TripEditor({ trip, onSave, onDelete, onClose, onCloseAutoFocus }: Props) {
  const saved = { name: trip.name, destination: trip.destination, start_date: trip.startDate }
  const { id, typed, field, run, hasFailed, hasTyped } = useDraft<TripField>(saved)

  async function save() {
    const changes = FIELDS.flatMap((name) => {
      const value = typed[name]?.trim()
      return value === undefined || value === saved[name] ? [] : [{ field: name, value }]
    })
    const isSaved = await onSave(changes)
    if (isSaved) onClose()
    return isSaved
  }

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    void run(save)
  }

  const titleRules = {
    required: true,
    maxLength: MAX_TITLE_LENGTH,
    pattern: '.*\\S.*',
    title: 'Not only spaces',
  }
  return (
    <EditorDialog
      title="Edit trip"
      description="Change the name, the destination or the start date of this trip."
      hasTyped={hasTyped}
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <form onSubmit={onSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
            <Input {...field('name')} {...titleRules} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-destination`}>Destination</FieldLabel>
            <Input {...field('destination')} {...titleRules} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-start_date`}>Start date</FieldLabel>
            <Input
              {...field('start_date')}
              type="date"
              required
              max={LAST_START_DATE}
              aria-describedby={`${id}-start_date-help`}
            />
            <FieldDescription id={`${id}-start_date-help`}>
              Every day of the trip moves with it.
            </FieldDescription>
          </Field>
          <div className="flex gap-2">
            <Button type="submit">Save</Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {onDelete && <DeleteTrip tripName={trip.name ?? 'this trip'} onDelete={onDelete} />}
          </div>
        </FieldGroup>
      </form>
    </EditorDialog>
  )
}
