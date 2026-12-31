import type { NewTrip } from '@/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MAX_TITLE_LENGTH } from '@/limits'
import { useSubmit } from '@/useSubmit'

// The server enforces this too.
const MAX_DAYS = 60

interface Props {
  onCreate: (trip: NewTrip) => Promise<void>
  onCancel: () => void
}

export function NewTripForm({ onCreate, onCancel }: Props) {
  const { error, isBusy, onSubmit } = useSubmit((field) =>
    onCreate({
      name: field('name'),
      destination: field('destination'),
      start_date: field('start_date'),
      day_count: Number(field('day_count')),
    }),
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>New trip</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input id="name" name="name" required maxLength={MAX_TITLE_LENGTH} />
            </Field>
            <Field>
              <FieldLabel htmlFor="destination">Destination</FieldLabel>
              <Input id="destination" name="destination" required maxLength={MAX_TITLE_LENGTH} />
            </Field>
            <Field>
              <FieldLabel htmlFor="start_date">Start date</FieldLabel>
              <Input id="start_date" name="start_date" type="date" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="day_count">Number of days</FieldLabel>
              <Input
                id="day_count"
                name="day_count"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_DAYS}
                required
              />
            </Field>
            <FieldError>{error}</FieldError>
            <div className="flex gap-2">
              <Button type="submit" disabled={isBusy}>
                Create trip
              </Button>
              <Button type="button" variant="ghost" disabled={isBusy} onClick={onCancel}>
                Cancel
              </Button>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
