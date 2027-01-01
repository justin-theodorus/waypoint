import { type Expense, idKey, type OperationId, type Traveller, type Trip } from '@waypoint/core'
import { type MouseEvent, useCallback, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AddTraveller } from '@/expenses/AddTraveller'
import { Balances } from '@/expenses/Balances'
import { expenseChanges } from '@/expenses/expenseChanges'
import { newDraft } from '@/expenses/expenseDraft'
import { ExpenseEditor } from '@/expenses/ExpenseEditor'
import { ExpenseList } from '@/expenses/ExpenseList'
import { ExpensePanels } from '@/expenses/ExpensePanels'
import { expenseName } from '@/expenses/expenseText'
import { amountText, formatMoney } from '@/expenses/money'
import { OpenButton } from '@/expenses/OpenButton'
import { type RepaymentDraft, RepaymentEditor } from '@/expenses/RepaymentEditor'
import type { Payment } from '@/expenses/settleUp'
import { TravellerEditor } from '@/expenses/TravellerEditor'
import { TravellerList } from '@/expenses/TravellerList'
import { showTravellers, travellerName } from '@/expenses/travellers'
import { MAX_TRAVELLERS } from '@/limits'
import { DeletedNotice } from '@/trip/DeletedNotice'
import type { Names } from '@/trip/MemberNames'
import type { TripSync } from '@/trip/TripSync'

type Opened =
  | { readonly type: 'new-expense' }
  | { readonly type: 'expense'; readonly expense: Expense }
  | { readonly type: 'repayment'; readonly draft: RepaymentDraft }
  | { readonly type: 'traveller'; readonly traveller: Traveller }

type Deleted = Extract<Opened, { type: 'expense' | 'traveller' }>

interface Props {
  trip: Trip
  sync: TripSync
  userId: string
  names: Names
}

/** The expenses, balances and travellers of a trip, and everything that changes them. */
export function EditableExpenses({ trip, sync, userId, names }: Props) {
  const changes = expenseChanges(sync)
  const undoButton = useRef<HTMLButtonElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const isUndoNext = useRef(false)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [deleted, setDeleted] = useState<Deleted | null>(null)
  const [restoredKey, setRestoredKey] = useState<string | null>(null)
  const clearRestored = useCallback(() => setRestoredKey(null), [setRestoredKey])

  const travellers = showTravellers(trip, userId)
  const present = travellers.all.filter(({ isRemoved }) => !isRemoved)
  const usedCurrencies = [
    ...new Set(trip.expenses.toReversed().map(({ revision }) => revision.currency)),
  ]
  const canAddTraveller = present.length < MAX_TRAVELLERS

  // An editor keeps showing the last version of what someone deletes.
  const openedNow = opened && findNow(trip, opened)
  if (openedNow && openedNow !== opened) setOpened(openedNow)

  function open(next: Opened, event: MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget
    setOpened(next)
  }

  function openRepayment(payment: Payment | null, event: MouseEvent<HTMLButtonElement>) {
    const draft = {
      from: payment ? idKey(payment.from) : '',
      to: payment ? idKey(payment.to) : '',
      amount: payment ? amountText(payment.amount, payment.currency) : '',
      currency: payment?.currency ?? usedCurrencies[0] ?? '',
    }
    open({ type: 'repayment', draft }, event)
  }

  /** Close an editor, unless another one is open by now. */
  function close(last: Opened) {
    setOpened((shown) => (shown && keyOf(shown) === keyOf(last) ? null : shown))
  }

  async function remove(last: Deleted) {
    const isSaved =
      last.type === 'expense'
        ? await changes.deleteExpense(last.expense.id)
        : await changes.removeTraveller(last.traveller.id)
    if (isSaved) {
      isUndoNext.current = true
      setDeleted(last)
      close(last)
    }
    return isSaved
  }

  const restore = (last: Deleted) =>
    last.type === 'expense'
      ? changes.restoreExpense(last.expense.id)
      : changes.restoreTraveller(last.traveller.id)

  async function undo(last: Deleted) {
    setDeleted(null)
    if (await restore(last)) setRestoredKey(keyOf(last))
    else setDeleted(last)
  }

  function onCloseAutoFocus(event: Event) {
    event.preventDefault()
    const isOpenerLeft = opener.current?.isConnected
    if (isUndoNext.current) undoButton.current?.focus()
    else (isOpenerLeft ? opener : addButton).current?.focus()
    isUndoNext.current = false
  }

  function renderEditor(shown: Opened) {
    const editorProps = { onClose: () => close(shown), onCloseAutoFocus }
    const isGone = !openedNow
    switch (shown.type) {
      case 'new-expense':
      case 'expense':
        return (
          <ExpenseEditor
            existing={
              shown.type === 'expense'
                ? {
                    expense: shown.expense,
                    isDeleted: isGone,
                    onDelete: () => remove(shown),
                    onRestore: () => restore(shown),
                  }
                : null
            }
            blank={newDraft(present, userId, usedCurrencies[0] ?? '')}
            travellers={travellers.all}
            usedCurrencies={usedCurrencies}
            onSave={(revision) =>
              shown.type === 'expense'
                ? changes.correctExpense(shown.expense.id, revision)
                : changes.addExpense(revision)
            }
            {...editorProps}
          />
        )
      case 'repayment':
        return (
          <RepaymentEditor
            draft={shown.draft}
            travellers={travellers.all}
            usedCurrencies={usedCurrencies}
            onSave={changes.addExpense}
            {...editorProps}
          />
        )
      case 'traveller':
        return (
          <TravellerEditor
            traveller={shown.traveller}
            userId={userId}
            names={names}
            isRemoved={isGone}
            canRestore={canAddTraveller}
            onSave={(change) => changes.changeTraveller(shown.traveller.id, change)}
            onRemove={() => remove(shown)}
            onRestore={() => restore(shown)}
            {...editorProps}
          />
        )
    }
  }

  return (
    <>
      <ExpensePanels
        expenses={
          <>
            <div className="flex flex-wrap gap-2">
              <Button
                ref={addButton}
                disabled={present.length === 0}
                onClick={(event) => open({ type: 'new-expense' }, event)}
              >
                Add an expense
              </Button>
              <Button
                variant="outline"
                disabled={travellers.all.length < 2}
                onClick={(event) => openRepayment(null, event)}
              >
                Record a repayment
              </Button>
            </div>
            {present.length === 0 && (
              <p className="text-muted-foreground">
                Add the travellers first, so that expenses can be split between them.
              </p>
            )}
            <ExpenseList
              expenses={trip.expenses}
              travellers={travellers}
              renderName={(expense, name) => (
                <OpenButton
                  isRestored={restoredKey === idKey(expense.id)}
                  onRestoredFocus={clearRestored}
                  onOpen={(event) => open({ type: 'expense', expense }, event)}
                >
                  {name}
                </OpenButton>
              )}
            />
          </>
        }
        balances={
          <Balances balances={trip.balances} travellers={travellers} onRecord={openRepayment} />
        }
        travellers={
          <>
            <TravellerList
              travellers={present}
              userId={userId}
              nameOf={names.nameOf}
              renderName={(traveller) => (
                <OpenButton
                  isRestored={restoredKey === traveller.key}
                  onRestoredFocus={clearRestored}
                  onOpen={(event) => open({ type: 'traveller', traveller }, event)}
                >
                  {traveller.label}
                </OpenButton>
              )}
            />
            <AddTraveller
              canAdd={canAddTraveller}
              onAdd={(name) => void changes.addTraveller(name)}
            />
          </>
        }
      />
      <output className="pointer-events-none fixed inset-x-4 bottom-4 flex justify-center">
        {deleted && !findNow(trip, deleted) && (
          <DeletedNotice
            text={describeDeleted(deleted)}
            canRestore={deleted.type === 'expense' || canAddTraveller}
            undoButton={undoButton}
            onUndo={() => void undo(deleted)}
            onDismiss={() => setDeleted(null)}
          />
        )}
      </output>
      {opened && renderEditor(opened)}
    </>
  )
}

/** The same with what it says now, or null if it is no longer on the trip. */
function findNow(trip: Trip, shown: Opened): Opened | null {
  switch (shown.type) {
    case 'new-expense':
    case 'repayment':
      return shown
    case 'expense': {
      const expense = findById(trip.expenses, shown.expense.id)
      if (expense === shown.expense) return shown
      return expense ? { type: 'expense', expense } : null
    }
    case 'traveller': {
      const traveller = findById(trip.travellers, shown.traveller.id)
      if (traveller === shown.traveller) return shown
      return traveller ? { type: 'traveller', traveller } : null
    }
  }
}

const findById = <Item extends { readonly id: OperationId }>(
  items: readonly Item[],
  id: OperationId,
) => items.find((item) => idKey(item.id) === idKey(id))

/** Text that is equal for editors of the same thing only. */
function keyOf(shown: Opened): string {
  switch (shown.type) {
    case 'expense':
      return idKey(shown.expense.id)
    case 'traveller':
      return idKey(shown.traveller.id)
    default:
      return shown.type
  }
}

function describeDeleted(deleted: Deleted): string {
  if (deleted.type === 'expense') {
    const { revision } = deleted.expense
    return `Deleted ${expenseName(revision)}, ${formatMoney(revision.amount, revision.currency)}.`
  }
  return `Removed ${travellerName(deleted.traveller)}. Their expenses still count.`
}
