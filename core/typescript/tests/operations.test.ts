import { describe, expect, it } from 'vitest'
import {
  FORMAT_VERSION,
  idKey,
  InvalidOperationError,
  type Operation,
  operationFromJson,
  operationToJson,
} from '../src/index.ts'

const OPERATION: Operation = {
  id: { replicaId: 'a1', seq: 3 },
  timestamp: { wallMs: 1_767_225_600_000, counter: 2 },
  author: 'c0ffee',
  change: {
    type: 'move_day',
    day: { replicaId: 'b2', seq: 7 },
    place: { parent: { replicaId: 'a1', seq: 2 }, side: 'left' },
  },
  formatVersion: 1,
}

describe('operation JSON', () => {
  it('reads back the operation it wrote', () => {
    expect(operationFromJson(operationToJson(OPERATION))).toStrictEqual(OPERATION)
  })

  it('has its keys in the same order however the operation was made', () => {
    const reordered = Object.fromEntries(Object.entries(OPERATION).toReversed()) as unknown

    expect(JSON.stringify(operationToJson(reordered as Operation))).toBe(
      JSON.stringify(operationToJson(OPERATION)),
    )
  })

  it.each(Object.keys(operationToJson(OPERATION)))('needs the key %s', (missing) => {
    const value = operationToJson(OPERATION)
    delete value[missing]

    expect(() => operationFromJson(value)).toThrow(InvalidOperationError)
  })

  it('says an operation is too new, whatever its shape', () => {
    const value = { format_version: FORMAT_VERSION + 1, something: 'else' }

    expect(() => operationFromJson(value)).toThrow('too new')
  })

  it.each([null, undefined, [], 'text', 1])('refuses %j', (value) => {
    expect(() => operationFromJson(value)).toThrow(InvalidOperationError)
  })
})

describe('idKey', () => {
  it('is equal for equal IDs only', () => {
    expect(idKey({ replicaId: 'a', seq: 11 })).toBe(idKey({ seq: 11, replicaId: 'a' }))
    expect(idKey({ replicaId: 'a', seq: 11 })).not.toBe(idKey({ replicaId: 'a1', seq: 1 }))
  })
})
