import { isCalendarDate } from './dates.ts'
import { isHexId } from './ids.ts'

export const FORMAT_VERSION = 1

const TRIP_FIELDS = ['name', 'start_date', 'destination'] as const
const SIDES = ['left', 'right'] as const
// Postgres cannot store NUL in text, and half of a surrogate pair cannot be written as UTF-8.
const UNSTORABLE = /[\0\p{Surrogate}]/u

/** Field names, sides and change types are written as they are in JSON. */
export type TripField = (typeof TRIP_FIELDS)[number]
export type Side = (typeof SIDES)[number]

/** An operation that no replica may make or accept. */
export class InvalidOperationError extends Error {
  override readonly name = 'InvalidOperationError'
}

/** A replica ID and a sequence number that goes up by exactly one per operation (ADR 0002). */
export interface OperationId {
  readonly replicaId: string
  readonly seq: number
}

/** A hybrid logical clock reading, used only to pick the winner of a field (ADR 0001). */
export interface Timestamp {
  readonly wallMs: number
  readonly counter: number
}

/**
 * A place in an ordered list, as a child of another place (ADR 0005).
 *
 * A place has the ID of the operation that made it. The parent null is the start of the list.
 */
export interface Place {
  readonly parent: OperationId | null
  readonly side: Side
}

/** Give a trip field a value. A start date is written YYYY-MM-DD. */
export interface SetTripField {
  readonly type: 'set_trip_field'
  readonly field: TripField
  readonly value: string
}

/** Add a day, which takes the ID of this operation. */
export interface AddDay {
  readonly type: 'add_day'
  readonly place: Place
}

/** Give a day another place. The day leaves its old one empty. */
export interface MoveDay {
  readonly type: 'move_day'
  readonly day: OperationId
  readonly place: Place
}

/** Take a day off the trip until it is restored (ADR 0003). */
export interface DeleteDay {
  readonly type: 'delete_day'
  readonly day: OperationId
}

/** Bring a deleted day back to wherever its winning move put it. */
export interface RestoreDay {
  readonly type: 'restore_day'
  readonly day: OperationId
}

export type Change = SetTripField | AddDay | MoveDay | DeleteDay | RestoreDay

/** One change to a trip, made by one replica and attributed to one user. */
export interface Operation {
  readonly id: OperationId
  readonly timestamp: Timestamp
  readonly author: string
  readonly change: Change
  readonly formatVersion: number
}

/** Text that is equal for equal IDs only, to compare them or to use them as keys. */
export function idKey(id: OperationId): string {
  return `${id.replicaId}:${id.seq}`
}

/** Negative if a comes before b, by replica ID as text and then by sequence number. */
export function compareIds(a: OperationId, b: OperationId): number {
  if (a.replicaId === b.replicaId) return a.seq - b.seq
  return a.replicaId < b.replicaId ? -1 : 1
}

export function compareTimestamps(a: Timestamp, b: Timestamp): number {
  return a.wallMs - b.wallMs || a.counter - b.counter
}

/** The timestamp of a change made at nowMs, always later than the latest one. */
export function nextTimestamp(latest: Timestamp, nowMs: number): Timestamp {
  if (nowMs > latest.wallMs) return { wallMs: nowMs, counter: 0 }
  if (latest.counter < Number.MAX_SAFE_INTEGER) {
    return { wallMs: latest.wallMs, counter: latest.counter + 1 }
  }
  return { wallMs: latest.wallMs + 1, counter: 0 }
}

/** The operations that must be here before this change can be applied. */
export function references(change: Change): OperationId[] {
  switch (change.type) {
    case 'set_trip_field':
      return []
    case 'add_day':
      return placeReferences(change.place)
    case 'move_day':
      return [change.day, ...placeReferences(change.place)]
    case 'delete_day':
    case 'restore_day':
      return [change.day]
  }
}

function placeReferences(place: Place): OperationId[] {
  return place.parent ? [place.parent] : []
}

/** The operation as a JSON object, with its keys always in the same order (ADR 0009). */
export function operationToJson(operation: Operation): Record<string, unknown> {
  return {
    format_version: operation.formatVersion,
    id: idToJson(operation.id),
    timestamp: { wall_ms: operation.timestamp.wallMs, counter: operation.timestamp.counter },
    author: operation.author,
    change: changeToJson(operation.change),
  }
}

function changeToJson(change: Change): Record<string, unknown> {
  switch (change.type) {
    case 'set_trip_field':
      return { type: change.type, field: change.field, value: change.value }
    case 'add_day':
      return { type: change.type, place: placeToJson(change.place) }
    case 'move_day':
      return { type: change.type, day: idToJson(change.day), place: placeToJson(change.place) }
    case 'delete_day':
    case 'restore_day':
      return { type: change.type, day: idToJson(change.day) }
  }
}

function idToJson(id: OperationId): Record<string, unknown> {
  return { replica_id: id.replicaId, seq: id.seq }
}

function placeToJson(place: Place): Record<string, unknown> {
  return { parent: place.parent && idToJson(place.parent), side: place.side }
}

/** Read a parsed JSON value, throwing InvalidOperationError unless it is a valid operation. */
export function operationFromJson(value: unknown): Operation {
  // First, because a newer format may have a different shape.
  if (isObject(value)) readFormatVersion(value['format_version'])
  const json = readObject('operation', value, [
    'format_version',
    'id',
    'timestamp',
    'author',
    'change',
  ])
  const operation: Operation = {
    id: readId('id', json.id),
    timestamp: readTimestamp(json.timestamp),
    author: readHexId('author', json.author),
    change: readChange(json.change),
    formatVersion: readFormatVersion(json.format_version),
  }
  const { replicaId, seq } = operation.id
  // Such an operation would be held forever, along with everything after it.
  if (references(operation.change).some((id) => id.replicaId === replicaId && id.seq >= seq)) {
    throw new InvalidOperationError('an operation can only refer to earlier ones')
  }
  return operation
}

function readFormatVersion(value: unknown): number {
  const version = readInteger('format_version', value, 1)
  if (version > FORMAT_VERSION) throw new InvalidOperationError('format_version is too new')
  return version
}

function readChange(value: unknown): Change {
  const type = isObject(value) ? value['type'] : undefined
  switch (type) {
    case 'set_trip_field': {
      const json = readObject('change', value, ['type', 'field', 'value'])
      const field = readOneOf('field', json.field, TRIP_FIELDS)
      return { type, field, value: readFieldValue(field, json.value) }
    }
    case 'add_day': {
      const json = readObject('change', value, ['type', 'place'])
      return { type, place: readPlace(json.place) }
    }
    case 'move_day': {
      const json = readObject('change', value, ['type', 'day', 'place'])
      return { type, day: readId('day', json.day), place: readPlace(json.place) }
    }
    case 'delete_day':
    case 'restore_day': {
      const json = readObject('change', value, ['type', 'day'])
      return { type, day: readId('day', json.day) }
    }
    default:
      throw new InvalidOperationError('unknown change type')
  }
}

function readFieldValue(field: TripField, value: unknown): string {
  if (typeof value !== 'string' || UNSTORABLE.test(value)) {
    throw new InvalidOperationError(`${field} must be text without NUL or lone surrogates`)
  }
  if (field === 'start_date' && !isCalendarDate(value)) {
    throw new InvalidOperationError('start_date must be a YYYY-MM-DD date')
  }
  return value
}

function readId(name: string, value: unknown): OperationId {
  const json = readObject(name, value, ['replica_id', 'seq'])
  return {
    replicaId: readHexId('replica_id', json.replica_id),
    seq: readInteger('seq', json.seq, 1),
  }
}

function readTimestamp(value: unknown): Timestamp {
  const json = readObject('timestamp', value, ['wall_ms', 'counter'])
  return {
    wallMs: readInteger('wall_ms', json.wall_ms, 0),
    counter: readInteger('counter', json.counter, 0),
  }
}

function readPlace(value: unknown): Place {
  const json = readObject('place', value, ['parent', 'side'])
  const parent = json.parent === null ? null : readId('parent', json.parent)
  const side = readOneOf('side', json.side, SIDES)
  if (!parent && side === 'left') {
    throw new InvalidOperationError('nothing comes before the start of the list')
  }
  return { parent, side }
}

function readObject<Key extends string>(
  name: string,
  value: unknown,
  keys: readonly Key[],
): Record<Key, unknown> {
  if (
    !isObject(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  ) {
    throw new InvalidOperationError(`${name} must be an object with the keys ${keys.join(', ')}`)
  }
  return value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readOneOf<Option extends string>(
  name: string,
  value: unknown,
  options: readonly Option[],
): Option {
  const option = options.find((each) => each === value)
  if (option === undefined) {
    throw new InvalidOperationError(`${name} must be one of ${options.join(', ')}`)
  }
  return option
}

function readHexId(name: string, value: unknown): string {
  if (typeof value !== 'string' || !isHexId(value)) {
    throw new InvalidOperationError(`${name} must be lowercase hexadecimal`)
  }
  return value
}

function readInteger(name: string, value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new InvalidOperationError(
      `${name} must be an integer from ${minimum} to ${Number.MAX_SAFE_INTEGER}`,
    )
  }
  return value
}
