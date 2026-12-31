import { describe, expect, it } from 'vitest'
import {
  InvalidOperationError,
  isRepayment,
  MAX_AMOUNT,
  type OperationId,
  Replica,
  type Revision,
} from '../src/index.ts'
import { ALICE, BOB, exchange } from './exchange.ts'

const UNKNOWN: OperationId = { replicaId: 'c', seq: 1 }

/** Two replicas that both have three travellers, and a dinner that Ada paid for all of them. */
function makeReplicas() {
  const a = new Replica('a', ALICE)
  const b = new Replica('b', BOB)
  const ada = a.addTraveller('Ada', { nowMs: 1 }).id
  const ben = a.addTraveller('Ben', { nowMs: 1 }).id
  const cleo = a.addTraveller('Cleo', { nowMs: 1 }).id
  exchange(a, b)
  const dinner = paid(ada, 1000, cleo, ada, ben)
  return { a, b, ada, ben, cleo, dinner }
}

function paid(payer: OperationId, amount: number, ...travellers: OperationId[]): Revision {
  const split = { type: 'equal', travellers } as const
  return { description: 'Dinner', amount, currency: 'EUR', payer, split }
}

function amounts(replica: Replica) {
  return replica.trip().balances.map(({ currency, amount }) => [currency, amount])
}

describe('expenses', () => {
  it('give balances, with leftover units for the lowest IDs', () => {
    const { a, ada, ben, cleo, dinner } = makeReplicas()

    const id = a.addExpense(dinner, { nowMs: 1 }).id

    expect(a.trip().expenses).toStrictEqual([{ id, revision: dinner }])
    expect(a.trip().balances).toStrictEqual([
      { currency: 'EUR', traveller: ada, amount: 666 },
      { currency: 'EUR', traveller: ben, amount: -333 },
      { currency: 'EUR', traveller: cleo, amount: -333 },
    ])
  })

  it('leave exactly the later one of two concurrent corrections', () => {
    const { a, b, ada, ben, cleo, dinner } = makeReplicas()
    const id = a.addExpense(dinner, { nowMs: 1 }).id
    exchange(a, b)
    const later: Revision = {
      description: 'Lunch',
      amount: 900,
      currency: 'JPY',
      payer: ben,
      split: {
        type: 'exact',
        shares: [
          { traveller: cleo, amount: 200 },
          { traveller: ada, amount: 700 },
        ],
      },
    }

    a.correctExpense(id, later, { nowMs: 9000 })
    b.correctExpense(id, paid(cleo, 500, ada), { nowMs: 5000 })
    exchange(a, b)

    expect(a.trip().expenses).toStrictEqual([{ id, revision: later }])
    expect(amounts(a)).toStrictEqual([
      ['JPY', -700],
      ['JPY', 900],
      ['JPY', -200],
    ])
    expect(b.trip()).toStrictEqual(a.trip())
  })

  it('keep their balances when only the description is corrected', () => {
    const { a, dinner } = makeReplicas()
    const id = a.addExpense(dinner, { nowMs: 1 }).id
    const before = a.trip().balances

    for (const description of ['Dinner in Kyoto', '']) {
      a.correctExpense(id, { ...dinner, description }, { nowMs: 1 })

      expect(a.trip().expenses).toStrictEqual([{ id, revision: { ...dinner, description } }])
      expect(a.trip().balances).toStrictEqual(before)
    }
  })

  it('can be deleted and restored, with the correction made meanwhile', () => {
    const { a, b, ada, ben, dinner } = makeReplicas()
    const id = a.addExpense(dinner, { nowMs: 1 }).id
    exchange(a, b)

    a.deleteExpense(id, { nowMs: 5000 })
    b.correctExpense(id, paid(ada, 300, ben), { nowMs: 9000 })
    exchange(a, b)
    expect(a.trip()).toMatchObject({ expenses: [], balances: [] })

    a.restoreExpense(id, { nowMs: 1 })
    exchange(a, b)
    expect(amounts(a)).toStrictEqual([
      ['EUR', 300],
      ['EUR', -300],
    ])
    expect(b.trip()).toStrictEqual(a.trip())
  })

  it('keep counting a removed traveller, who can still repay', () => {
    const { a, ada, ben, cleo, dinner } = makeReplicas()
    a.addExpense(dinner, { nowMs: 1 })

    a.deleteTraveller(ben, { nowMs: 1 })
    expect(a.trip().travellers.map(({ id }) => id)).toStrictEqual([ada, cleo])
    expect(a.trip().removedTravellers).toStrictEqual([{ id: ben, name: 'Ben', member: null }])

    a.addExpense(paid(ben, 333, ada), { nowMs: 1 })
    expect(amounts(a)).toStrictEqual([
      ['EUR', 333],
      ['EUR', 0],
      ['EUR', -333],
    ])
  })

  it('are repayments when one traveller paid entirely for another', () => {
    const { ada, ben, cleo } = makeReplicas()
    const shares = [{ traveller: ben, amount: 5 }]

    for (const description of ['', 'Dinner', 'Repayment']) {
      expect(isRepayment({ ...paid(ada, 5, ben), description })).toBe(true)
      expect(isRepayment({ ...paid(ada, 5, ben, cleo), description })).toBe(false)
    }
    expect(isRepayment({ ...paid(ada, 5), split: { type: 'exact', shares } })).toBe(true)
    expect(isRepayment(paid(ada, 5, { ...ada }))).toBe(false)
  })

  it('are refused when they make no sense, and use no sequence number', () => {
    const { a, ada, ben } = makeReplicas()
    const before = a.versionVector()

    for (const revision of [
      paid(ada, 10.5, ben),
      paid(ada, MAX_AMOUNT + 1, ben),
      paid(ada, 10),
      paid(ada, 10, ben, ben),
      { ...paid(ada, 10, ben), currency: 'eur' },
      { ...paid(ada, 10, ben), description: 'a\0b' },
    ]) {
      expect(() => a.addExpense(revision, { nowMs: 1 })).toThrow(InvalidOperationError)
    }

    expect(a.versionVector()).toStrictEqual(before)
  })

  it('are refused with someone who was never a traveller', () => {
    const { a, ada, dinner } = makeReplicas()
    const id = a.addExpense(dinner, { nowMs: 1 }).id

    for (const revision of [paid(UNKNOWN, 10, ada), paid(ada, 10, id)]) {
      expect(() => a.addExpense(revision, { nowMs: 1 })).toThrow('not a traveller')
      expect(() => a.correctExpense(id, revision, { nowMs: 1 })).toThrow('not a traveller')
    }
  })

  it('that are not on the trip cannot be changed', () => {
    const { a, ada, dinner } = makeReplicas()
    const id = a.addExpense(dinner, { nowMs: 1 }).id
    expect(() => a.restoreExpense(id, { nowMs: 1 })).toThrow('not deleted')
    a.deleteExpense(id, { nowMs: 1 })

    for (const missing of [id, ada, UNKNOWN]) {
      expect(() => a.correctExpense(missing, dinner, { nowMs: 1 })).toThrow('not on the trip')
      expect(() => a.deleteExpense(missing, { nowMs: 1 })).toThrow('not on the trip')
    }
  })
})
