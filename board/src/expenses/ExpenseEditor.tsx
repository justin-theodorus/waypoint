import { type Expense, isRepayment, type Revision } from '@waypoint/core'
import { type SyntheticEvent, useRef, useState } from 'react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  draftOf,
  type ExpenseDraft,
  inField,
  isSameRevision,
  readDraft,
  shareField,
} from '@/expenses/expenseDraft'
import { GoneNotice } from '@/expenses/GoneNotice'
import { MoneyFields } from '@/expenses/MoneyFields'
import { SplitFields } from '@/expenses/SplitFields'
import { TravellerSelect } from '@/expenses/TravellerSelect'
import type { ShownTraveller } from '@/expenses/travellers'
import { MAX_DESCRIPTION_LENGTH } from '@/limits'
import { EditorDialog } from '@/trip/EditorDialog'
import { useDraft } from '@/trip/useDraft'

/** An expense that is being corrected. */
interface Existing {
  readonly expense: Expense
  /** Whether someone deleted it since it was opened. */
  readonly isDeleted: boolean
  readonly onDelete: () => Promise<boolean>
  readonly onRestore: () => Promise<boolean>
}

interface Props {
  /** Null to add an expense. */
  existing: Existing | null
  /** What the form for a new expense starts with. */
  blank: ExpenseDraft
  travellers: readonly ShownTraveller[]
  usedCurrencies: readonly string[]
  /** Returns whether it was saved. The editor stays open if not, to keep what was typed. */
  onSave: (revision: Revision) => Promise<boolean>
  onClose: () => void
  /** Called when the editor gives the focus back. */
  onCloseAutoFocus: (event: Event) => void
}

/** Adds, corrects or deletes an expense. A repayment is one too. */
export function ExpenseEditor(props: Props) {
  const { existing, onSave, onClose } = props
  const amountInput = useRef<HTMLInputElement>(null)
  const splitFields = useRef<HTMLFieldSetElement>(null)
  const [hasTried, setHasTried] = useState(false)
  // Kept as it was, so that nothing changes the currency of an amount already typed.
  const [blank] = useState(props.blank)
  const latest = existing?.expense.revision ?? null
  const [corrected, setCorrected] = useState(latest)
  const saved = corrected ? draftOf(corrected) : blank
  const { id, field, run, hasFailed, hasTyped } = useDraft<string>(saved)
  // A correction replaces the whole expense, so once something is typed the form no longer mixes in
  // what others make of it.
  const isOutdated = corrected !== null && latest !== null && !isSameRevision(corrected, latest)
  if (isOutdated && !hasTyped) setCorrected(latest)

  // Someone who is no longer part of anything on the trip must not drop out of a form in use.
  const [known, setKnown] = useState(props.travellers)
  if (!hasTyped && known !== props.travellers) setKnown(props.travellers)
  const current = new Set(props.travellers.map(({ key }) => key))
  const gone = known.filter(({ key }) => !current.has(key))
  const isInForm = (key: string) =>
    [saved.payer, field('payer').value].includes(key) ||
    [inField(key), shareField(key)].some((name) => saved[name] || field(name).value)
  const travellers = [
    ...props.travellers.filter(({ key, isRemoved }) => !isRemoved || isInForm(key)),
    ...gone.filter(({ key }) => isInForm(key)),
  ]
  const read = readDraft((name) => field(name).value, travellers)

  async function save(revision: Revision) {
    const isUnchanged = latest !== null && isSameRevision(revision, latest)
    const isSaved = isUnchanged || (await onSave(revision))
    if (isSaved) onClose()
    return isSaved
  }

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    setHasTried(true)
    const { revision } = read
    if (revision) void run(() => save(revision))
    else if (read.amountError) amountInput.current?.focus()
    else findWrongField(splitFields.current)?.focus()
  }

  const isDeleted = existing?.isDeleted ?? false
  const kind = latest && isRepayment(latest) ? 'repayment' : 'expense'
  return (
    <EditorDialog
      title={existing ? `Edit ${kind}` : 'Add an expense'}
      description="Say what was paid, by whom and for whom."
      hasTyped={hasTyped}
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={props.onCloseAutoFocus}
    >
      {existing?.isDeleted && (
        <GoneNotice
          text={`Someone deleted this ${kind}.`}
          canRestore
          onRestore={() => void run(existing.onRestore)}
        />
      )}
      {isOutdated && hasTyped && !isDeleted && (
        <Alert>
          <AlertTitle>
            Someone else has corrected this {kind} meanwhile. Saving replaces their correction.
          </AlertTitle>
        </Alert>
      )}
      <form onSubmit={onSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={`${id}-description`}>What was it for?</FieldLabel>
            <Input {...field('description')} maxLength={MAX_DESCRIPTION_LENGTH} />
          </Field>
          <MoneyFields
            amount={field('amount')}
            currency={field('currency')}
            usedCurrencies={props.usedCurrencies}
            amountError={hasTried ? read.amountError : null}
            amountInput={amountInput}
          />
          <TravellerSelect label="Paid by" field={field('payer')} travellers={travellers} />
          <SplitFields ref={splitFields} field={field} travellers={travellers} read={read} />
          <div className="flex gap-2">
            <Button type="submit" disabled={isDeleted}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {existing && (
              <Button
                type="button"
                variant="destructive"
                className="ml-auto"
                disabled={isDeleted}
                onClick={() => void run(existing.onDelete)}
              >
                Delete {kind}
              </Button>
            )}
          </div>
        </FieldGroup>
      </form>
    </EditorDialog>
  )
}

function findWrongField(fields: HTMLElement | null): HTMLElement | null | undefined {
  return (
    fields?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
    fields?.querySelector<HTMLElement>('button, input')
  )
}
