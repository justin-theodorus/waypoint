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
  const payers = largestFirst(balances.filter(({ amount }) => amount < 0))
  const receivers = largestFirst(balances.filter(({ amount }) => amount > 0))
  const payments: Payment[] = []
  let [payer, receiver] = [payers.shift(), receivers.shift()]
  while (payer && receiver) {
    const amount = Math.min(payer.left, receiver.left)
    const { currency, traveller: from } = payer
    payments.push({ currency, from, to: receiver.traveller, amount })
    payer = takeOff(payer, amount) ?? payers.shift()
    receiver = takeOff(receiver, amount) ?? receivers.shift()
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
