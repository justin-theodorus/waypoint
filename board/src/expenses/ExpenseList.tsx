import { type Expense, idKey } from '@waypoint/core'
import type { ReactNode } from 'react'
import { describeSplit, expenseName } from '@/expenses/expenseText'
import { formatMoney } from '@/expenses/money'
import type { ShownTravellers } from '@/expenses/travellers'

interface Props {
  expenses: readonly Expense[]
  travellers: ShownTravellers
  /** Shows the name in another way, such as a button. */
  renderName?: (expense: Expense, name: string) => ReactNode
}

/** Every expense and repayment, the newest first. */
export function ExpenseList({ expenses, travellers, renderName }: Props) {
  if (expenses.length === 0) return <p className="text-muted-foreground">No expenses yet.</p>
  return (
    <ul aria-label="All expenses" className="flex flex-col divide-y">
      {expenses.toReversed().map((expense) => {
        const { revision } = expense
        const name = expenseName(revision)
        return (
          <li key={idKey(expense.id)} className="flex items-start justify-between gap-4 py-2">
            <div className="min-w-0">
              {renderName?.(expense, name) ?? (
                <p className="py-1 leading-snug font-medium break-words">{name}</p>
              )}
              <p className="break-words text-muted-foreground">
                {describeSplit(revision, travellers.labelOf)}
              </p>
            </div>
            <span className="shrink-0 py-1 font-medium tabular-nums">
              {formatMoney(revision.amount, revision.currency)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
