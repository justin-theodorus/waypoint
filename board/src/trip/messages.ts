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
import type { Person, Pointer, Presence, Target } from '@/presence/presence'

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
      /** An earlier version of the server does not. */
      takesPresence: boolean
    }
  | { type: 'ops'; ops: Operation[] }
  | { type: 'vector'; versionVector: Record<string, number> }
  | { type: 'role'; role: Role }
  /** Who came or moved, and the connections of those who left. */
  | { type: 'presence'; people: Person[]; left: string[] }
  /** Asks where the user is, to find out whether they are still there. */
  | { type: 'presence_check' }
  | { type: 'ack'; opIds: OperationId[] }
  /** Whether the trip was full is part of `rejected`, which earlier versions of the app know. */
  | { type: 'error'; code: string; message: string; isTripFull: boolean }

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
        takesPresence: message.takes_presence === true,
      }
    case 'ops':
      return { type: 'ops', ops: readList(message.ops).map(operationFromJson) }
    case 'vector':
      return { type: 'vector', versionVector: readVersionVector(message.version_vector) }
    case 'role':
      return { type: 'role', role: readRole(message.role) }
    case 'presence':
      return {
        type: 'presence',
        people: readList(message.people).map(readPerson),
        left: readList(message.left).map(String),
      }
    case 'presence_check':
      return { type: 'presence_check' }
    case 'ack':
      return { type: 'ack', opIds: readList(message.op_ids).map(readId) }
    case 'error':
      return {
        type: 'error',
        code: String(message.code),
        message: String(message.message),
        isTripFull: message.reason === 'trip_full',
      }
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

export function presenceMessage({ place, dragging, pointer }: Presence): string {
  return JSON.stringify({
    type: 'presence',
    place: place && targetToJson(place),
    dragging: dragging && targetToJson(dragging),
    pointer,
  })
}

const targetToJson = ({ type, id }: Target) => ({
  type,
  id: { replica_id: id.replicaId, seq: id.seq },
})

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

function readPerson(value: unknown): Person {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.user_id !== 'string') {
    throw new Error('the message has an unreadable person')
  }
  return {
    connectionId: value.id,
    userId: value.user_id,
    movedAtMs: Number(value.moved_at),
    place: readTarget(value.place),
    dragging: readTarget(value.dragging),
    pointer: readPointer(value.pointer),
  }
}

function readTarget(value: unknown): Target | null {
  if (value === null) return null
  if (!isObject(value) || (value.type !== 'day' && value.type !== 'stop')) {
    throw new Error('the message has an unreadable day or stop')
  }
  return { type: value.type, id: readId(value.id) }
}

function readPointer(value: unknown): Pointer | null {
  if (value === null) return null
  if (!isObject(value) || typeof value.x !== 'number' || typeof value.y !== 'number') {
    throw new Error('the message has an unreadable pointer')
  }
  return { x: value.x, y: value.y }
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
