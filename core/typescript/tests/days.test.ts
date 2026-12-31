import { describe, expect, it } from 'vitest'
import { type Operation, type OperationId, Replica } from '../src/index.ts'

const ALICE = 'a11ce0'
const BOB = 'b0b000'
const UNKNOWN: OperationId = { replicaId: 'c', seq: 1 }

function exchange(first: Replica, second: Replica) {
  second.receive(first.missingFrom(second.versionVector()))
  first.receive(second.missingFrom(first.versionVector()))
}

/** Two replicas that both have the same three days. */
function makeReplicas() {
  const a = new Replica('a', ALICE)
  const b = new Replica('b', BOB)
  const first = a.addDay({ after: null, nowMs: 1 }).id
  const second = a.addDay({ after: first, nowMs: 1 }).id
  const third = a.addDay({ after: second, nowMs: 1 }).id
  exchange(a, b)
  return { a, b, first, second, third }
}

function order(replica: Replica) {
  return replica.trip().days.map((day) => day.id)
}

describe('days', () => {
  it('can be added anywhere in the order', () => {
    const { a, first, second, third } = makeReplicas()

    const front = a.addDay({ after: null, nowMs: 1 }).id
    const middle = a.addDay({ after: first, nowMs: 1 }).id
    const end = a.addDay({ after: third, nowMs: 1 }).id

    expect(order(a)).toStrictEqual([front, first, middle, second, third, end])
  })

  it('move in one operation, to the front and back', () => {
    const { a, b, first, second, third } = makeReplicas()
    const before = a.versionVector()

    const move = a.moveDay(third, { after: null, nowMs: 1 })

    expect(a.missingFrom(before)).toStrictEqual([move])
    b.receive([move])
    expect(order(a)).toStrictEqual([third, first, second])
    expect(order(b)).toStrictEqual([third, first, second])

    a.moveDay(third, { after: second, nowMs: 1 })
    expect(order(a)).toStrictEqual([first, second, third])
  })

  it('stay in order when one moves after itself', () => {
    const { a, first, second, third } = makeReplicas()

    a.moveDay(second, { after: second, nowMs: 1 })

    expect(order(a)).toStrictEqual([first, second, third])
  })

  it('can be deleted, restored and deleted again', () => {
    const { a, b, first, second, third } = makeReplicas()

    a.deleteDay(second, { nowMs: 1 })
    expect(order(a)).toStrictEqual([first, third])

    a.restoreDay(second, { nowMs: 1 })
    expect(order(a)).toStrictEqual([first, second, third])

    exchange(a, b)
    b.deleteDay(second, { nowMs: 1 })
    exchange(a, b)
    expect(order(a)).toStrictEqual([first, third])
    expect(order(b)).toStrictEqual([first, third])
  })

  it('are found by an ID that is equal but not the same object', () => {
    const { a, first, second, third } = makeReplicas()

    a.moveDay({ ...first }, { after: { ...third }, nowMs: 1 })

    expect(order(a)).toStrictEqual([second, third, first])
  })

  it.each<[string, (replica: Replica, day: OperationId) => Operation]>([
    ['move', (replica, day) => replica.moveDay(day, { after: null, nowMs: 1 })],
    ['delete', (replica, day) => replica.deleteDay(day, { nowMs: 1 })],
    ['follow', (replica, day) => replica.addDay({ after: day, nowMs: 1 })],
  ])('that are not on the trip are refused: %s', (_, change) => {
    const { a, first } = makeReplicas()
    a.deleteDay(first, { nowMs: 1 })
    const before = a.versionVector()

    for (const missing of [first, UNKNOWN]) {
      expect(() => change(a, missing)).toThrow('not on the trip')
    }

    expect(a.versionVector()).toStrictEqual(before)
  })

  it('that are not deleted cannot be restored', () => {
    const { a, first } = makeReplicas()

    for (const day of [first, UNKNOWN]) {
      expect(() => a.restoreDay(day, { nowMs: 1 })).toThrow('not deleted')
    }
  })

  it('release an operation from elsewhere that waited for them', () => {
    const { a } = makeReplicas()
    // Only a faulty replica refers to a day before it exists.
    a.receive([
      {
        id: { replicaId: 'b', seq: 1 },
        timestamp: { wallMs: 1, counter: 0 },
        author: BOB,
        change: { type: 'delete_day', day: { replicaId: 'a', seq: 4 } },
        formatVersion: 1,
      },
    ])
    const before = order(a)

    a.addDay({ after: null, nowMs: 1 })

    expect(a.versionVector()).toStrictEqual({ a: 4, b: 1 })
    expect(order(a)).toStrictEqual(before)
  })

  it('can be read after many moves', () => {
    const { a, first, second, third } = makeReplicas()

    for (let round = 0; round < 1000; round++) {
      a.moveDay(first, { after: second, nowMs: 1 })
      a.moveDay(second, { after: first, nowMs: 1 })
    }

    expect(order(a)).toStrictEqual([first, second, third])
  })
})
