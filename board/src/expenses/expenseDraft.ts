import { idKey, type Revision, type Split } from '@waypoint/core'
import { amountText, explainAmount, formatMoney, parseAmount } from '@/expenses/money'
import type { ShownTraveller } from '@/expenses/travellers'

/** An expense as the text of its form. The fields of a traveller end in their key. */
export type ExpenseDraft = Readonly<Record<string, string>>

export const SPLIT_TYPES = { equal: 'Equally', exact: 'By exact amounts' } as const
export const IS_IN = 'yes'
export const inField = (key: string) => `in ${key}`
export const shareField = (key: string) => `share ${key}`

export function newDraft(
  travellers: readonly ShownTraveller[],
  userId: string,
  currency: string,
): ExpenseDraft {
  const present = travellers.filter(({ isRemoved }) => !isRemoved)
  const [you, ...others] = present.filter(({ member }) => member === userId)
  return {
    currency,
    // With several travellers linked to the user, only they know who paid.
    payer: you && others.length === 0 ? you.key : '',
    split: 'equal',
    ...Object.fromEntries(present.map(({ key }) => [inField(key), IS_IN])),
  }
}

export function draftOf({ description, amount, currency, payer, split }: Revision): ExpenseDraft {
  const travellers =
    split.type === 'equal' ? split.travellers : split.shares.map(({ traveller }) => traveller)
  const shares = split.type === 'equal' ? [] : split.shares
  return {
    description,
    amount: amountText(amount, currency),
    currency,
    payer: idKey(payer),
    split: split.type,
    ...Object.fromEntries(travellers.map((id) => [inField(idKey(id)), IS_IN])),
    ...Object.fromEntries(
      shares.map((share) => [
        shareField(idKey(share.traveller)),
        amountText(share.amount, currency),
      ]),
    ),
  }
}

export interface ReadDraft {
  /** Null while something is wrong or missing. */
  readonly revision: Revision | null
  readonly amountError: string | null
  /** The travellers whose share is not an amount. */
  readonly wrongShares: ReadonlySet<string>
  readonly splitError: string | null
}

/** What the form says, among the travellers it shows. */
export function readDraft(
  valueOf: (field: string) => string,
  travellers: readonly ShownTraveller[],
): ReadDraft {
  const currency = valueOf('currency')
  // Zero is typed for an amount, but never means anything.
  const amount = parseAmount(valueOf('amount'), currency) || null
  const payer = travellers.find(({ key }) => key === valueOf('payer'))
  const { split, wrongShares, splitError } =
    valueOf('split') === 'exact'
      ? readShares(valueOf, travellers, currency, amount)
      : readEqualSplit(valueOf, travellers)
  const isComplete = amount && currency && payer && split && !splitError
  return {
    revision: isComplete
      ? { description: valueOf('description').trim(), amount, currency, payer: payer.id, split }
      : null,
    amountError: amount ? null : explainAmount(currency),
    wrongShares,
    splitError,
  }
}

interface ReadSplit {
  readonly split: Split
  readonly wrongShares: ReadonlySet<string>
  readonly splitError: string | null
}

function readEqualSplit(
  valueOf: (field: string) => string,
  travellers: readonly ShownTraveller[],
): ReadSplit {
  const chosen = travellers.filter(({ key }) => valueOf(inField(key)) === IS_IN)
  return {
    split: { type: 'equal', travellers: chosen.map(({ id }) => id) },
    wrongShares: new Set(),
    splitError: chosen.length > 0 ? null : 'Choose at least one traveller.',
  }
}

function readShares(
  valueOf: (field: string) => string,
  travellers: readonly ShownTraveller[],
  currency: string,
  expected: number | null,
): ReadSplit {
  const read = travellers.map(({ id, key }) => ({
    traveller: id,
    key,
    amount: parseAmount(valueOf(shareField(key)).trim() || '0', currency),
  }))
  const wrongShares = new Set(read.filter(({ amount }) => amount === null).map(({ key }) => key))
  const shares = read.flatMap(({ traveller, amount }) => (amount ? [{ traveller, amount }] : []))
  const sum = shares.reduce((all, { amount }) => all + amount, 0)
  return {
    split: { type: 'exact', shares },
    wrongShares,
    splitError: wrongShares.size > 0 ? explainAmount(currency) : compare(sum, expected, currency),
  }
}

/** Says what is wrong if the shares do not add up. Without an amount there is nothing to say. */
function compare(sum: number, expected: number | null, currency: string): string | null {
  if (!expected || !currency || sum === expected) return null
  const added = `The shares add up to ${formatMoney(sum, currency)}`
  const difference = formatMoney(Math.abs(expected - sum), currency)
  return `${added}, which is ${difference} too ${sum < expected ? 'little' : 'much'}.`
}

/** Whether two revisions say the same, whatever the order of their splits. */
export function isSameRevision(a: Revision, b: Revision): boolean {
  return asText(a) === asText(b)
}

function asText(revision: Revision): string {
  const draft = draftOf(revision)
  return JSON.stringify(Object.entries(draft).toSorted(([a], [b]) => (a < b ? -1 : 1)))
}
