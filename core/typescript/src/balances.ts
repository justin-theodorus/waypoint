import { compareIds, idKey, type OperationId, type Revision } from './operations.ts'

/** What a traveller is owed in one currency, in minor units, or owes if it is negative. */
export interface Balance {
  readonly currency: string
  readonly traveller: OperationId
  readonly amount: number
}

/**
 * The balances that the counting revisions of all expenses give, by currency and traveller.
 *
 * Everyone who is part of an expense in a currency has one there, even if it is zero. Those of one
 * currency always add up to zero.
 */
export function balances(revisions: readonly Revision[]): Balance[] {
  const amounts = new Map<string, Balance>()
  const add = (currency: string, traveller: OperationId, amount: number) => {
    const key = `${currency} ${idKey(traveller)}`
    amounts.set(key, { currency, traveller, amount: (amounts.get(key)?.amount ?? 0) + amount })
  }
  for (const revision of revisions) {
    add(revision.currency, revision.payer, revision.amount)
    for (const { traveller, amount } of shares(revision)) add(revision.currency, traveller, -amount)
  }
  return [...amounts.values()].toSorted(compareBalances)
}

/** What each traveller in the split carries. Together this is always the whole amount. */
function shares({ amount, split }: Revision) {
  if (split.type === 'exact') return split.shares
  const leftover = amount % split.travellers.length
  const share = (amount - leftover) / split.travellers.length
  return split.travellers
    .toSorted(compareIds)
    .map((traveller, index) => ({ traveller, amount: index < leftover ? share + 1 : share }))
}

function compareBalances(a: Balance, b: Balance): number {
  if (a.currency === b.currency) return compareIds(a.traveller, b.traveller)
  return a.currency < b.currency ? -1 : 1
}
