// The test vectors shared with the Python core. core/vectors/README.md describes them.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  InvalidOperationError,
  type OperationId,
  operationFromJson,
  operationToJson,
  Replica,
  type Trip,
} from '../src/index.ts'

interface TripVector {
  description: string
  steps: { receive: unknown[]; trip: unknown; version_vector: Record<string, number> }[]
}

interface OperationVectors {
  operations: { description: string; text: string }[]
}

interface RefusedVectors {
  operation: Record<string, unknown>
  refused: { description: string; replace: Record<string, unknown> }[]
}

const VECTORS = new URL('../../vectors/', import.meta.url)
// No vector has operations from this replica.
const READER_ID = 'f'

function readVectors(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, VECTORS), 'utf8'))
}

function idToJson(id: OperationId) {
  return { replica_id: id.replicaId, seq: id.seq }
}

function tripToJson(trip: Trip) {
  return {
    name: trip.name,
    start_date: trip.startDate,
    destination: trip.destination,
    days: trip.days.map((day) => ({ id: idToJson(day.id), date: day.date })),
  }
}

const trips = readdirSync(new URL('trips/', VECTORS)).map((file) => ({
  file,
  steps: (readVectors(`trips/${file}`) as TripVector).steps,
}))
const { operations } = readVectors('operations.json') as OperationVectors
const { operation: accepted, refused } = readVectors('refused-operations.json') as RefusedVectors

describe.each(trips)('$file', ({ steps }) => {
  it('gives the expected trip after each step', () => {
    const replica = new Replica(READER_ID, 'f00d')

    for (const step of steps) {
      replica.receive(step.receive.map(operationFromJson))
      expect(tripToJson(replica.trip())).toStrictEqual(step.trip)
      expect(replica.versionVector()).toStrictEqual(step.version_vector)
    }
  })

  it('gives the same trip in reverse order with duplicates', () => {
    const replica = new Replica(READER_ID, 'f00d')
    const received = steps.flatMap((step) => step.receive).map(operationFromJson)

    replica.receive(received.toReversed().flatMap((operation) => [operation, operation]))

    const last = steps.at(-1)
    expect(tripToJson(replica.trip())).toStrictEqual(last?.trip)
    expect(replica.versionVector()).toStrictEqual(last?.version_vector)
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
