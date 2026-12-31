import { isRepayment, type Revision } from '@waypoint/core'
import { formatMoney } from '@/expenses/money'
import type { ShownTravellers } from '@/expenses/travellers'

const LIST = new Intl.ListFormat('en')

/** What to call an expense. Its description may be empty. */
export function expenseName(revision: Revision): string {
  return revision.description.trim() || (isRepayment(revision) ? 'Repayment' : 'Unnamed expense')
}

/** Who paid for whom. */
export function describeSplit(revision: Revision, { labelOf }: ShownTravellers): string {
  const { payer, split, currency } = revision
  const paidBy = `Paid by ${labelOf(payer)}`
  if (split.type === 'equal') {
    const names = LIST.format(split.travellers.map(labelOf))
    return split.travellers.length === 1
      ? `${paidBy} for ${names}`
      : `${paidBy}, split equally between ${names}`
  }
  const shares = split.shares.map(
    ({ traveller, amount }) => `${labelOf(traveller)} ${formatMoney(amount, currency)}`,
  )
  return `${paidBy}, split by exact amounts: ${LIST.format(shares)}`
}
