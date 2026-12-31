import type { Balance, OperationId } from '@waypoint/core'

export interface Payment {
  readonly currency: string
  readonly from: OperationId
  readonly to: OperationId
  readonly amount: number
}

/**
 * Payments that bring every balance in one currency to zero, at most one fewer than travellers.
 *
 * Whoever owes most pays whoever is owed most. The same balances give everyone the same payments.
 */
export function settleUp(balances: readonly Balance[]): Payment[] {
  const debtors = largestFirst(balances.filter(({ amount }) => amount < 0))
  const creditors = largestFirst(balances.filter(({ amount }) => amount > 0))
  const payments: Payment[] = []
  let [debtor, creditor] = [debtors.shift(), creditors.shift()]
  while (debtor && creditor) {
    const amount = Math.min(debtor.left, creditor.left)
    const { currency, traveller: from } = debtor
    payments.push({ currency, from, to: creditor.traveller, amount })
    debtor = takeOff(debtor, amount) ?? debtors.shift()
    creditor = takeOff(creditor, amount) ?? creditors.shift()
  }
  return payments
}

interface Unsettled extends Balance {
  /** What is still to pay or to receive, always above zero. */
  readonly left: number
}

const largestFirst = (balances: readonly Balance[]): Unsettled[] =>
  balances
    .map((balance) => ({ ...balance, left: Math.abs(balance.amount) }))
    .toSorted((a, b) => b.left - a.left)

/** What remains of it, or null if that is nothing. */
const takeOff = (unsettled: Unsettled, amount: number): Unsettled | null =>
  unsettled.left > amount ? { ...unsettled, left: unsettled.left - amount } : null
