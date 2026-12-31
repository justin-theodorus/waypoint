import { describe, expect, it } from 'vitest'
import { InvalidOperationError, type Operation, type OperationId, Replica } from '../src/index.ts'
import { ALICE, BOB, exchange } from './exchange.ts'

const UNKNOWN: OperationId = { replicaId: 'c', seq: 1 }

/** Two replicas that both have one traveller. */
function makeReplicas() {
  const a = new Replica('a', ALICE)
  const b = new Replica('b', BOB)
  const ada = a.addTraveller('Ada', { nowMs: 1 }).id
  exchange(a, b)
  return { a, b, ada }
}

describe('travellers', () => {
  it('show in the order they were added', () => {
    const { a, b, ada } = makeReplicas()

    // The later one has the lower ID.
    const child = b.addTraveller('Child', { nowMs: 5 }).id
    const friend = a.addTraveller('Friend', { nowMs: 9 }).id
    exchange(a, b)

    expect(a.trip().travellers).toStrictEqual([
      { id: ada, name: 'Ada', member: null },
      { id: child, name: 'Child', member: null },
      { id: friend, name: 'Friend', member: null },
    ])
    expect(b.trip()).toStrictEqual(a.trip())
  })

  it('keep a concurrent name and link', () => {
    const { a, b, ada } = makeReplicas()

    a.setTravellerName(ada, 'Ada L.', { nowMs: 2 })
    b.setTravellerMember(ada, BOB, { nowMs: 3 })
    exchange(a, b)
    expect(a.trip().travellers).toStrictEqual([{ id: ada, name: 'Ada L.', member: BOB }])
    expect(b.trip()).toStrictEqual(a.trip())

    a.setTravellerMember(ada, null, { nowMs: 4 })
    expect(a.trip().travellers).toStrictEqual([{ id: ada, name: 'Ada L.', member: null }])
  })

  it('can be deleted and restored, with the changes made meanwhile', () => {
    const { a, b, ada } = makeReplicas()

    a.deleteTraveller(ada, { nowMs: 5 })
    b.setTravellerName(ada, 'Ada L.', { nowMs: 9 })
    exchange(a, b)
    expect(a.trip()).toMatchObject({ travellers: [], removedTravellers: [] })

    b.restoreTraveller({ ...ada }, { nowMs: 9 })
    exchange(a, b)
    expect(a.trip().travellers).toStrictEqual([{ id: ada, name: 'Ada L.', member: null }])
    expect(b.trip()).toStrictEqual(a.trip())
  })

  it.each<[string, (replica: Replica, traveller: OperationId) => Operation]>([
    ['rename', (replica, traveller) => replica.setTravellerName(traveller, 'Ada', { nowMs: 1 })],
    ['link', (replica, traveller) => replica.setTravellerMember(traveller, ALICE, { nowMs: 1 })],
    ['delete', (replica, traveller) => replica.deleteTraveller(traveller, { nowMs: 1 })],
  ])('that are not on the trip are refused: %s', (_, change) => {
    const { a, ada } = makeReplicas()
    a.deleteTraveller(ada, { nowMs: 1 })
    const before = a.versionVector()

    for (const missing of [ada, UNKNOWN]) {
      expect(() => change(a, missing)).toThrow('traveller is not on the trip')
    }

    expect(a.versionVector()).toStrictEqual(before)
  })

  it('that are not deleted cannot be restored', () => {
    const { a, ada } = makeReplicas()

    for (const traveller of [ada, UNKNOWN]) {
      expect(() => a.restoreTraveller(traveller, { nowMs: 1 })).toThrow('not deleted')
    }
  })

  it('refuse a member that is not an ID', () => {
    const { a, ada } = makeReplicas()

    expect(() => a.setTravellerMember(ada, 'ada@example.com', { nowMs: 1 })).toThrow(
      InvalidOperationError,
    )
  })
})
