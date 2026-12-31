import {
  FORMAT_VERSION,
  type Operation,
  operationFromJson,
  type OperationId,
  operationToJson,
  type Snapshot,
  snapshotFromJson,
} from '@waypoint/core'
import type { Role } from '@/api'

/** What the server sends. */
export type ServerMessage =
  | {
      type: 'catchup'
      role: Role
      /** Null if the operations are enough. Otherwise they are all that came after it. */
      snapshot: Snapshot | null
      ops: Operation[]
      versionVector: Record<string, number>
      serverMs: number
    }
  | { type: 'ops'; ops: Operation[] }
  | { type: 'vector'; versionVector: Record<string, number> }
  | { type: 'role'; role: Role }
  | { type: 'ack'; opIds: OperationId[] }
  | { type: 'error'; code: string; message: string }

/** Read a message from the server, or throw if this version of the app cannot. */
export function readServerMessage(data: unknown): ServerMessage {
  const message: unknown = typeof data === 'string' ? JSON.parse(data) : null
  if (!isObject(message)) throw new Error('the message is not an object')
  switch (message.type) {
    case 'catchup':
      return {
        type: 'catchup',
        role: readRole(message.role),
        snapshot: message.snapshot === undefined ? null : snapshotFromJson(message.snapshot),
        ops: readList(message.ops).map(operationFromJson),
        versionVector: readVersionVector(message.version_vector),
        serverMs: readTime(message.server_time),
      }
    case 'ops':
      return { type: 'ops', ops: readList(message.ops).map(operationFromJson) }
    case 'vector':
      return { type: 'vector', versionVector: readVersionVector(message.version_vector) }
    case 'role':
      return { type: 'role', role: readRole(message.role) }
    case 'ack':
      return { type: 'ack', opIds: readList(message.op_ids).map(readId) }
    case 'error':
      return { type: 'error', code: String(message.code), message: String(message.message) }
    default:
      throw new Error('the message has an unknown type')
  }
}

export function helloMessage(
  tripId: string,
  userId: string,
  versionVector: Record<string, number>,
  isReconnect: boolean,
): string {
  return JSON.stringify({
    type: 'hello',
    trip_id: tripId,
    user_id: userId,
    version_vector: versionVector,
    format_version: FORMAT_VERSION,
    is_reconnect: isReconnect,
  })
}

export function opsMessage(operations: readonly Operation[]): string {
  return JSON.stringify({ type: 'ops', ops: operations.map(operationToJson) })
}

/** Ask for everything that a replica with this version vector lacks. */
export function vectorMessage(versionVector: Record<string, number>): string {
  return JSON.stringify({ type: 'vector', version_vector: versionVector })
}

function readId(value: unknown): OperationId {
  if (!isObject(value) || typeof value.replica_id !== 'string' || typeof value.seq !== 'number') {
    throw new Error('the message has an unreadable operation ID')
  }
  return { replicaId: value.replica_id, seq: value.seq }
}

function readRole(value: unknown): Role {
  if (value !== 'owner' && value !== 'editor' && value !== 'viewer') {
    throw new Error('the message has an unknown role')
  }
  return value
}

function readVersionVector(value: unknown): Record<string, number> {
  if (!isObject(value)) throw new Error('the message lacks a version vector')
  return Object.fromEntries(
    Object.entries(value).map(([replicaId, seq]) => {
      if (typeof seq !== 'number') throw new Error('the message has an unreadable version vector')
      return [replicaId, seq]
    }),
  )
}

function readTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('the message lacks a time')
  }
  return value
}

function readList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('the message lacks a list')
  return value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
