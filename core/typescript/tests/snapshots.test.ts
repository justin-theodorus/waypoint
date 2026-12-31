import { describe, expect, it } from 'vitest'
import {
  FORMAT_VERSION,
  InvalidOperationError,
  Replica,
  type Snapshot,
  snapshotFromJson,
  snapshotToJson,
} from '../src/index.ts'
import { ALICE, BOB } from './exchange.ts'

/** The snapshot after a trip through storage or the network. */
function copy(snapshot: Snapshot): Snapshot {
  return snapshotFromJson(JSON.parse(JSON.stringify(snapshotToJson(snapshot))))
}

describe('a snapshot', () => {
  it('of an empty trip can be loaded', () => {
    const loaded = new Replica('b', BOB, copy(new Replica('a', ALICE).snapshot()))

    expect(loaded.trip()).toStrictEqual(new Replica('c', BOB).trip())
    expect(loaded.versionVector()).toStrictEqual({})
  })

  it('leaves out superseded operations', () => {
    const replica = new Replica('a', ALICE)
    const stop = replica.addStop({ day: null, after: null, nowMs: 1 }).id
    for (let round = 0; round < 50; round++) {
      replica.setTripField('name', 'Japan', { nowMs: 1 })
      replica.setStopField(stop, 'name', 'Ramen', { nowMs: 1 })
      replica.setVote(stop, true, { nowMs: 1 })
    }

    expect(replica.snapshot().operations).toHaveLength(4)
  })

  it('lets a reopened replica continue its sequence and clock', () => {
    const before = new Replica('a', ALICE)
    before.setTripField('name', 'fast clock', { nowMs: 5000 })
    const reopened = new Replica('a', ALICE, copy(before.snapshot()))

    const operation = reopened.setTripField('name', 'slow clock', { nowMs: 1 })

    expect(operation.id).toStrictEqual({ replicaId: 'a', seq: 2 })
    expect(operation.timestamp).toStrictEqual({ wallMs: 5000, counter: 1 })
    expect(reopened.trip().name).toBe('slow clock')
  })

  it('leaves out held operations, which can arrive again', () => {
    const a = new Replica('a', ALICE)
    const b = new Replica('b', BOB)
    const first = a.setTripField('name', 'Japan', { nowMs: 1 })
    const second = a.setTripField('name', 'Kyoto', { nowMs: 2 })
    b.receive([second])

    const loaded = new Replica('c', BOB, copy(b.snapshot()))
    expect(loaded.versionVector()).toStrictEqual({})

    loaded.receive([first])
    expect(loaded.trip().name).toBe('Japan')
    loaded.receive([second])
    expect(loaded.trip().name).toBe('Kyoto')
  })

  it('does not change with the replica that it came from or that started from it', () => {
    const a = new Replica('a', ALICE)
    a.setTripField('name', 'Japan', { nowMs: 1 })
    const snapshot = a.snapshot()
    const before = snapshotToJson(snapshot)

    a.setTripField('name', 'Kyoto', { nowMs: 1 })
    new Replica('b', BOB, snapshot).setTripField('name', 'Osaka', { nowMs: 1 })

    expect(snapshotToJson(snapshot)).toStrictEqual(before)
  })

  it('has the same text in whatever order replicas were heard', () => {
    const fromA = new Replica('a', ALICE).setTripField('name', 'Japan', { nowMs: 1 })
    const fromB = new Replica('b', BOB).setTripField('name', 'Kyoto', { nowMs: 2 })
    const [first, second] = [new Replica('c', BOB), new Replica('d', BOB)]

    first.receive([fromA, fromB])
    second.receive([fromB, fromA])

    expect(JSON.stringify(snapshotToJson(first.snapshot()))).toBe(
      JSON.stringify(snapshotToJson(second.snapshot())),
    )
  })

  it('leaves a replica that started from it unable to list earlier operations', () => {
    const a = new Replica('a', ALICE)
    a.setTripField('name', 'Japan', { nowMs: 1 })
    const loaded = new Replica('c', BOB, copy(a.snapshot()))
    const fromA = a.setTripField('name', 'Kyoto', { nowMs: 2 })
    loaded.receive([fromA])
    const own = loaded.setTripField('destination', 'Kyoto', { nowMs: 3 })

    expect(loaded.missingFrom({ a: 1 })).toStrictEqual([fromA, own])
    expect(loaded.missingFrom({ a: 2, b: 4 })).toStrictEqual([own])
    // Listing only the later ones would hide that the first one is missing.
    for (const vector of [{}, { b: 4, c: 1 }]) {
      expect(() => loaded.missingFrom(vector)).toThrow('before the snapshot')
    }
  })

  it('combines with another one when neither covers the other', () => {
    const [a, b] = [new Replica('a', ALICE), new Replica('b', BOB)]
    const stop = a.addStop({ day: null, after: null, nowMs: 1 })
    b.receive([stop])
    a.setStopField(stop.id, 'name', 'Ramen', { nowMs: 2 })
    b.setStopField(stop.id, 'name', 'Sushi', { nowMs: 3 })
    b.addStop({ day: null, after: stop.id, nowMs: 4 })

    const combined = Replica.combineSnapshots(copy(a.snapshot()), copy(b.snapshot()))

    expect(combined.versionVector).toStrictEqual({ a: 2, b: 2 })
    a.receive(b.missingFrom({ a: 1 }))
    expect(new Replica('c', BOB, copy(combined)).trip()).toStrictEqual(a.trip())
    // Without the name that lost.
    expect(combined.operations).toHaveLength(a.snapshot().operations.length)
  })

  it('is refused as too new, whatever its shape', () => {
    const value = { format_version: FORMAT_VERSION + 1, something: 'else' }

    expect(() => snapshotFromJson(value)).toThrow('too new')
  })

  it.each([null, undefined, [], 'text', {}, { format_version: 1 }])('cannot be %j', (value) => {
    expect(() => snapshotFromJson(value)).toThrow(InvalidOperationError)
  })
})
