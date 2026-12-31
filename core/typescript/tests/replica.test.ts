import { describe, expect, it } from 'vitest'
import { InvalidOperationError, type Operation, Replica, type Trip } from '../src/index.ts'

const ALICE = 'a11ce0'
const BOB = 'b0b000'
const EMPTY: Trip = { name: null, startDate: null, destination: null, days: [] }

function makeReplicas() {
  return { a: new Replica('a', ALICE), b: new Replica('b', BOB) }
}

function exchange(first: Replica, second: Replica) {
  second.receive(first.missingFrom(second.versionVector()))
  first.receive(second.missingFrom(first.versionVector()))
}

describe('a replica', () => {
  it('starts with an empty trip', () => {
    const { a } = makeReplicas()

    expect(a.trip()).toStrictEqual(EMPTY)
    expect(a.versionVector()).toStrictEqual({})
  })

  it.each([
    ['A', ALICE],
    ['', ALICE],
    ['a', 'Alice'],
  ])('refuses the IDs %j and %j', (replicaId, author) => {
    expect(() => new Replica(replicaId, author)).toThrow('hexadecimal')
  })

  it('shows a local change at once and returns its operation', () => {
    const { a } = makeReplicas()

    const operation = a.setTripField('name', 'Japan', { nowMs: 1000 })

    expect(a.trip().name).toBe('Japan')
    expect(operation).toStrictEqual({
      id: { replicaId: 'a', seq: 1 },
      timestamp: { wallMs: 1000, counter: 0 },
      author: ALICE,
      change: { type: 'set_trip_field', field: 'name', value: 'Japan' },
      formatVersion: 1,
    })
  })

  it('counts without gaps, and never goes back in time, when the clock jumps', () => {
    const { a } = makeReplicas()

    const made = [5, 9000, 3].map((nowMs) => a.setTripField('name', 'Japan', { nowMs }))

    expect(made.map((operation) => operation.id.seq)).toStrictEqual([1, 2, 3])
    expect(made.map((operation) => operation.timestamp)).toStrictEqual([
      { wallMs: 5, counter: 0 },
      { wallMs: 9000, counter: 0 },
      { wallMs: 9000, counter: 1 },
    ])
  })

  it('uses no sequence number for a change it refuses', () => {
    const { a } = makeReplicas()

    expect(() => a.setTripField('start_date', 'next week', { nowMs: 1 })).toThrow(
      InvalidOperationError,
    )
    expect(() => a.setTripField('name', 'Japan', { nowMs: 1.5 })).toThrow(InvalidOperationError)

    expect(a.versionVector()).toStrictEqual({})
    expect(a.setTripField('name', 'Japan', { nowMs: 1 }).id.seq).toBe(1)
  })

  it('beats a change it has seen, despite a slow clock', () => {
    const { a, b } = makeReplicas()
    b.receive([a.setTripField('name', 'fast clock', { nowMs: 9_000_000 })])

    b.setTripField('name', 'slow clock', { nowMs: 1 })
    exchange(a, b)

    expect(a.trip().name).toBe('slow clock')
    expect(b.trip().name).toBe('slow clock')
  })

  it('beats a change whose counter is at its limit', () => {
    const { b } = makeReplicas()
    const limit: Operation = {
      id: { replicaId: 'a', seq: 1 },
      timestamp: { wallMs: 1000, counter: Number.MAX_SAFE_INTEGER },
      author: ALICE,
      change: { type: 'set_trip_field', field: 'name', value: 'limit' },
      formatVersion: 1,
    }
    b.receive([limit])

    const after = b.setTripField('name', 'after', { nowMs: 1000 })

    expect(b.trip().name).toBe('after')
    expect(after.timestamp).toStrictEqual({ wallMs: 1001, counter: 0 })
  })

  it('lists only what another version vector is missing', () => {
    const { a, b } = makeReplicas()
    a.setTripField('name', 'Japan', { nowMs: 1 })
    const second = a.setTripField('name', 'Italy', { nowMs: 2 })
    const fromB = b.setTripField('destination', 'Rome', { nowMs: 1 })
    a.receive([fromB])

    expect(a.missingFrom({ a: 1 })).toStrictEqual([second, fromB])
    expect(a.missingFrom({ a: 2, b: 1 })).toStrictEqual([])
    expect(a.missingFrom({ a: 9, b: 9, c: 9 })).toStrictEqual([])
  })

  it('does not list held operations', () => {
    const { a, b } = makeReplicas()
    a.setTripField('name', 'Japan', { nowMs: 1 })

    b.receive([a.setTripField('name', 'Italy', { nowMs: 2 })])

    expect(b.missingFrom({})).toStrictEqual([])
  })

  it('is not changed through the version vector it returned', () => {
    const { a } = makeReplicas()
    a.setTripField('name', 'Japan', { nowMs: 1 })

    a.versionVector()['a'] = 7

    expect(a.versionVector()).toStrictEqual({ a: 1 })
  })

  it('continues its sequence and clock when it is reopened', () => {
    const { a } = makeReplicas()
    a.setTripField('name', 'Japan', { nowMs: 5000 })
    const reopened = new Replica('a', ALICE)
    reopened.receive(a.missingFrom({}))

    const operation = reopened.setTripField('name', 'Italy', { nowMs: 1 })

    expect(operation.id).toStrictEqual({ replicaId: 'a', seq: 2 })
    expect(reopened.trip().name).toBe('Italy')
  })
})
