// The test vectors shared with the Python core. core/vectors/README.md describes them.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  InvalidOperationError,
  operationFromJson,
  operationToJson,
  Replica,
  snapshotFromJson,
  snapshotToJson,
} from '../src/index.ts'
import { deletedToJson, tripToJson } from './trip-json.ts'

interface SnapshotJson {
  operations: unknown[]
}

interface TripVector {
  description: string
  start_from?: unknown
  steps: {
    receive: unknown[]
    trip: unknown
    deleted?: unknown
    version_vector: Record<string, number>
    snapshot?: SnapshotJson
  }[]
}

interface OperationVectors {
  operations: { description: string; text: string }[]
}

interface RefusedVectors {
  operation: Record<string, unknown>
  refused: { description: string; replace: Record<string, unknown> }[]
}

interface RefusedSnapshotVectors {
  snapshot: Record<string, unknown>
  refused: { description: string; replace: Record<string, unknown> }[]
}

interface RestampedVectors {
  cases: {
    description: string
    known: unknown[]
    pending: { id: object }[]
    server_ms: number
    lead_ms: number
    restamped: { id: object; timestamp: object }[]
  }[]
}

const VECTORS = new URL('../../vectors/', import.meta.url)
// No vector has operations from this replica.
const READER_ID = 'f'

function readVectors(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, VECTORS), 'utf8'))
}

function makeReader(startFrom: unknown) {
  if (startFrom === undefined) return new Replica(READER_ID, 'f00d')
  return new Replica(READER_ID, 'f00d', snapshotFromJson(startFrom))
}

/** The snapshot without the order of its operations, which depends on when they arrived. */
function inAnyOrder(snapshot: SnapshotJson) {
  const operations = snapshot.operations.map((each) =>
    JSON.stringify(operationToJson(operationFromJson(each))),
  )
  return { ...snapshot, operations: operations.toSorted() }
}

const trips = ['trips', 'formats'].flatMap((directory) =>
  readdirSync(new URL(`${directory}/`, VECTORS)).map((name) => {
    const file = `${directory}/${name}`
    const { start_from: startFrom, steps } = readVectors(file) as TripVector
    return { file, startFrom, steps }
  }),
)
const { operations } = readVectors('operations.json') as OperationVectors
const { operation: accepted, refused } = readVectors('refused-operations.json') as RefusedVectors

const refusedSnapshots = readVectors('refused-snapshots.json') as RefusedSnapshotVectors

describe.each(trips)('$file', ({ startFrom, steps }) => {
  it('gives the expected trip after each step', () => {
    const replica = makeReader(startFrom)

    for (const step of steps) {
      replica.receive(step.receive.map(operationFromJson))
      expect(tripToJson(replica.trip())).toStrictEqual(step.trip)
      expect(deletedToJson(replica.deleted())).toStrictEqual(step.deleted ?? {})
      expect(replica.versionVector()).toStrictEqual(step.version_vector)
      const snapshot = snapshotToJson(replica.snapshot())
      if (step.snapshot) expect(snapshot).toStrictEqual(step.snapshot)
      const loaded = new Replica(READER_ID, 'f00d', snapshotFromJson(snapshot))
      expect(tripToJson(loaded.trip())).toStrictEqual(step.trip)
      expect(deletedToJson(loaded.deleted())).toStrictEqual(step.deleted ?? {})
      expect(loaded.versionVector()).toStrictEqual(step.version_vector)
    }
  })

  it('gives the same trip in reverse order with duplicates', () => {
    const replica = makeReader(startFrom)
    const received = steps.flatMap((step) => step.receive).map(operationFromJson)

    replica.receive(received.toReversed().flatMap((operation) => [operation, operation]))

    const last = steps.at(-1)
    expect(tripToJson(replica.trip())).toStrictEqual(last?.trip)
    expect(deletedToJson(replica.deleted())).toStrictEqual(last?.deleted ?? {})
    expect(replica.versionVector()).toStrictEqual(last?.version_vector)
    if (last?.snapshot) {
      const snapshot = snapshotToJson(replica.snapshot()) as unknown as SnapshotJson
      expect(inAnyOrder(snapshot)).toStrictEqual(inAnyOrder(last.snapshot))
    }
  })
})

describe('operation JSON', () => {
  it.each(operations)('writes exactly the shared text of $description', ({ text }) => {
    expect(JSON.stringify(operationToJson(operationFromJson(JSON.parse(text))))).toBe(text)
  })

  it('accepts the operation that refused ones are made from', () => {
    expect(operationToJson(operationFromJson(accepted))).toStrictEqual(accepted)
  })

  it.each(refused)('refuses $description', ({ replace }) => {
    expect(() => operationFromJson({ ...accepted, ...replace })).toThrow(InvalidOperationError)
  })
})

describe('pending operations', () => {
  const { cases } = readVectors('restamped-operations.json') as RestampedVectors

  it.each(cases)('get the right timestamps after $description', (vector) => {
    const replica = makeReader(undefined)
    replica.receive(vector.known.map(operationFromJson))

    const restamped = replica.restamp(vector.pending.map(operationFromJson), {
      serverMs: vector.server_ms,
      leadMs: vector.lead_ms,
    })

    // Nothing else about them changes.
    const expected = vector.restamped.map((each) => {
      const id = JSON.stringify(each.id)
      return { ...vector.pending.find((other) => JSON.stringify(other.id) === id), ...each }
    })
    expect(restamped.map(operationToJson)).toStrictEqual(expected)
  })
})

describe('snapshot JSON', () => {
  const { snapshot: accepted, refused } = refusedSnapshots

  it('accepts the snapshot that refused ones are made from', () => {
    expect(snapshotToJson(snapshotFromJson(accepted))).toStrictEqual(accepted)
  })

  it.each(refused)('refuses $description', ({ replace }) => {
    expect(() => snapshotFromJson({ ...accepted, ...replace })).toThrow(InvalidOperationError)
  })
})
