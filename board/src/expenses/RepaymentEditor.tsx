import type { Revision } from '@waypoint/core'
import { type SyntheticEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { FieldGroup } from '@/components/ui/field'
import { inField, IS_IN, readDraft } from '@/expenses/expenseDraft'
import { MoneyFields } from '@/expenses/MoneyFields'
import { TravellerSelect } from '@/expenses/TravellerSelect'
import type { ShownTraveller } from '@/expenses/travellers'
import { EditorDialog } from '@/trip/EditorDialog'
import { useDraft } from '@/trip/useDraft'

/** A repayment as the text of its form, with travellers by key. */
export type RepaymentDraft = Readonly<Record<'from' | 'to' | 'amount' | 'currency', string>>

interface Props {
  /** What the form starts with. */
  draft: RepaymentDraft
  /** Removed ones too, so that they can settle what they owe. */
  travellers: readonly ShownTraveller[]
  usedCurrencies: readonly string[]
  /** Returns whether it was saved. The editor stays open if not, to keep what was typed. */
  onSave: (revision: Revision) => Promise<boolean>
  onClose: () => void
  /** Called when the editor gives the focus back. */
  onCloseAutoFocus: (event: Event) => void
}

/** Records that one traveller paid another back. */
export function RepaymentEditor(props: Props) {
  const { travellers, usedCurrencies, onSave, onClose, onCloseAutoFocus } = props
  const amountInput = useRef<HTMLInputElement>(null)
  const [hasTried, setHasTried] = useState(false)
  const [draft] = useState(props.draft)
  const { field, run, hasFailed, hasTyped } = useDraft<keyof RepaymentDraft>(draft)
  const from = field('from').value
  const receivers = travellers.filter(({ key }) => key !== from)

  const values: Record<string, string> = {
    amount: field('amount').value,
    currency: field('currency').value,
    payer: from,
    [inField(field('to').value)]: IS_IN,
  }
  const { revision, amountError } = readDraft((name) => values[name] ?? '', travellers)

  async function save(repayment: Revision) {
    const isSaved = await onSave(repayment)
    if (isSaved) onClose()
    return isSaved
  }

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    setHasTried(true)
    if (revision) void run(() => save(revision))
    else if (amountError) amountInput.current?.focus()
  }

  return (
    <EditorDialog
      title="Record a repayment"
      description="Say who paid whom back, and how much."
      hasTyped={hasTyped}
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <form onSubmit={onSubmit}>
        <FieldGroup className="gap-4">
          <TravellerSelect label="From" field={field('from')} travellers={travellers} />
          <TravellerSelect label="To" field={field('to')} travellers={receivers} />
          <MoneyFields
            amount={field('amount')}
            currency={field('currency')}
            usedCurrencies={usedCurrencies}
            amountError={hasTried ? amountError : null}
            amountInput={amountInput}
          />
          <div className="flex gap-2">
            <Button type="submit">Save</Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </FieldGroup>
      </form>
    </EditorDialog>
  )
}
