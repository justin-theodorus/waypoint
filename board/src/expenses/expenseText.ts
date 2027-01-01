import { isRepayment, type OperationId, type Revision } from '@waypoint/core'
import { formatMoney } from '@/expenses/money'

/** What to call a traveller. */
type LabelOf = (traveller: OperationId) => string

const LIST = new Intl.ListFormat('en')

/** What to call an expense. Its description may be empty. */
export function expenseName(revision: Revision): string {
  return revision.description.trim() || (isRepayment(revision) ? 'Repayment' : 'Unnamed expense')
}

/** Who paid for whom. */
export const describeSplit = (revision: Revision, labelOf: LabelOf): string =>
  `Paid by ${labelOf(revision.payer)}${describeWhom(revision, labelOf)}`

/** All of an expense but its description. */
export const describeRevision = (revision: Revision, labelOf: LabelOf): string =>
  `${formatMoney(revision.amount, revision.currency)}, paid by ${labelOf(revision.payer)}` +
  describeWhom(revision, labelOf)

function describeWhom({ split, currency }: Revision, labelOf: LabelOf): string {
  if (split.type === 'equal') {
    const names = LIST.format(split.travellers.map(labelOf))
    return split.travellers.length === 1 ? ` for ${names}` : `, split equally between ${names}`
  }
  const shares = split.shares.map(
    ({ traveller, amount }) => `${labelOf(traveller)} ${formatMoney(amount, currency)}`,
  )
  return `, split by exact amounts: ${LIST.format(shares)}`
}
