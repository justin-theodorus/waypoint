import {
  FORMAT_VERSION,
  type Operation,
  operationFromJson,
  type OperationId,
  operationToJson,
} from '@waypoint/core'

/** What the server sends. The time it sends with a catch-up is not used yet. */
export type ServerMessage =
  | { type: 'catchup' | 'ops'; ops: Operation[] }
  | { type: 'ack'; opIds: OperationId[] }
  | { type: 'error'; code: string; message: string }

/** Read a message from the server, or throw if this version of the app cannot. */
export function readServerMessage(data: unknown): ServerMessage {
  const message: unknown = typeof data === 'string' ? JSON.parse(data) : null
  if (!isObject(message)) throw new Error('the message is not an object')
  switch (message.type) {
    case 'catchup':
    case 'ops':
      return { type: message.type, ops: readList(message.ops).map(operationFromJson) }
    case 'ack':
      return { type: 'ack', opIds: readList(message.op_ids).map(readId) }
    case 'error':
      return { type: 'error', code: String(message.code), message: String(message.message) }
    default:
      throw new Error('the message has an unknown type')
  }
}

export function helloMessage(tripId: string, versionVector: Record<string, number>): string {
  return JSON.stringify({
    type: 'hello',
    trip_id: tripId,
    version_vector: versionVector,
    format_version: FORMAT_VERSION,
  })
}

export function opsMessage(operations: readonly Operation[]): string {
  return JSON.stringify({ type: 'ops', ops: operations.map(operationToJson) })
}

function readId(value: unknown): OperationId {
  if (!isObject(value) || typeof value.replica_id !== 'string' || typeof value.seq !== 'number') {
    throw new Error('the message has an unreadable operation ID')
  }
  return { replicaId: value.replica_id, seq: value.seq }
}

function readList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('the message lacks a list')
  return value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
