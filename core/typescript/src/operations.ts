import { isCalendarDate } from './dates.ts'
import { isHexId } from './ids.ts'

export const FORMAT_VERSION = 1

const TRIP_FIELDS = ['name', 'start_date', 'destination'] as const
const STOP_FIELDS = ['name', 'time', 'notes', 'link'] as const
const SIDES = ['left', 'right'] as const
// Postgres cannot store NUL in text, and half of a surrogate pair cannot be written as UTF-8.
const UNSTORABLE = /[\0\p{Surrogate}]/u
const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/
// People click links, so nothing that a browser would run.
const LINK_START = /^https?:\/\//

/** Field names, sides and change types are written as they are in JSON. */
export type TripField = (typeof TRIP_FIELDS)[number]
export type StopField = (typeof STOP_FIELDS)[number]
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

/** A point on the map, in millionths of a degree. */
export interface Location {
  readonly latitudeE6: number
  readonly longitudeE6: number
}

/** Add a stop, which takes the ID of this operation, to a day or to Ideas if day is null. */
export interface AddStop {
  readonly type: 'add_stop'
  readonly day: OperationId | null
  readonly place: Place
}

/** Give a stop another position: a day, or Ideas if day is null, and a place there. */
export interface MoveStop {
  readonly type: 'move_stop'
  readonly stop: OperationId
  readonly day: OperationId | null
  readonly place: Place
}

/**
 * Give a stop field a value, or clear it with null.
 *
 * A time is written HH:MM on a 24-hour clock, and a link starts with http:// or https://.
 */
export interface SetStopField {
  readonly type: 'set_stop_field'
  readonly stop: OperationId
  readonly field: StopField
  readonly value: string | null
}

/** Give a stop a location, or clear it with null. */
export interface SetStopLocation {
  readonly type: 'set_stop_location'
  readonly stop: OperationId
  readonly location: Location | null
}

/**
 * Give the author's vote on a stop, true for yes and false for no, or take it back with null.
 *
 * The voter is the author of the operation, so nobody can vote for someone else.
 */
export interface SetVote {
  readonly type: 'set_vote'
  readonly stop: OperationId
  readonly value: boolean | null
}

/** Take a stop off the trip until it is restored (ADR 0003). */
export interface DeleteStop {
  readonly type: 'delete_stop'
  readonly stop: OperationId
}

/** Bring a deleted stop back, with every change made to it meanwhile. */
export interface RestoreStop {
  readonly type: 'restore_stop'
  readonly stop: OperationId
}

export type Change =
  | SetTripField
  | AddDay
  | MoveDay
  | DeleteDay
  | RestoreDay
  | AddStop
  | MoveStop
  | SetStopField
  | SetStopLocation
  | SetVote
  | DeleteStop
  | RestoreStop

/** One change to a trip, made by one replica and attributed to one user. */
export interface Operation {
  readonly id: OperationId
  readonly timestamp: Timestamp
  readonly author: string
  readonly change: Change
  readonly formatVersion: number
}

/**
 * A trip that a replica can start from without every operation that led to it (ADR 0010).
 *
 * It covers every operation up to its version vector, but holds only those that the trip still
 * depends on, in an order in which they can be applied.
 */
export interface Snapshot {
  readonly versionVector: Readonly<Record<string, number>>
  readonly latestTimestamp: Timestamp
  readonly operations: readonly Operation[]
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
    case 'add_stop':
      return [...optionalReference(change.day), ...placeReferences(change.place)]
    case 'move_stop':
      return [change.stop, ...optionalReference(change.day), ...placeReferences(change.place)]
    case 'set_stop_field':
    case 'set_stop_location':
    case 'set_vote':
    case 'delete_stop':
    case 'restore_stop':
      return [change.stop]
  }
}

function placeReferences(place: Place): OperationId[] {
  return optionalReference(place.parent)
}

function optionalReference(id: OperationId | null): OperationId[] {
  return id ? [id] : []
}

/** The operation as a JSON object, with its keys always in the same order (ADR 0009). */
export function operationToJson(operation: Operation): Record<string, unknown> {
  return {
    format_version: operation.formatVersion,
    id: idToJson(operation.id),
    timestamp: timestampToJson(operation.timestamp),
    author: operation.author,
    change: changeToJson(operation.change),
  }
}

/** The snapshot as a JSON object. */
export function snapshotToJson(snapshot: Snapshot): Record<string, unknown> {
  // Sorted, so that the text does not depend on the order in which replicas were heard.
  const versionVector = Object.entries(snapshot.versionVector).toSorted(([a], [b]) =>
    a < b ? -1 : 1,
  )
  return {
    format_version: FORMAT_VERSION,
    version_vector: Object.fromEntries(versionVector),
    latest_timestamp: timestampToJson(snapshot.latestTimestamp),
    operations: snapshot.operations.map(operationToJson),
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
    case 'add_stop':
      return {
        type: change.type,
        day: optionalIdToJson(change.day),
        place: placeToJson(change.place),
      }
    case 'move_stop':
      return {
        type: change.type,
        stop: idToJson(change.stop),
        day: optionalIdToJson(change.day),
        place: placeToJson(change.place),
      }
    case 'set_stop_field':
      return {
        type: change.type,
        stop: idToJson(change.stop),
        field: change.field,
        value: change.value,
      }
    case 'set_stop_location':
      return {
        type: change.type,
        stop: idToJson(change.stop),
        location: change.location && locationToJson(change.location),
      }
    case 'set_vote':
      return { type: change.type, stop: idToJson(change.stop), value: change.value }
    case 'delete_stop':
    case 'restore_stop':
      return { type: change.type, stop: idToJson(change.stop) }
  }
}

function optionalIdToJson(id: OperationId | null): Record<string, unknown> | null {
  return id && idToJson(id)
}

function idToJson(id: OperationId): Record<string, unknown> {
  return { replica_id: id.replicaId, seq: id.seq }
}

function timestampToJson(timestamp: Timestamp): Record<string, unknown> {
  return { wall_ms: timestamp.wallMs, counter: timestamp.counter }
}

function placeToJson(place: Place): Record<string, unknown> {
  return { parent: optionalIdToJson(place.parent), side: place.side }
}

function locationToJson(location: Location): Record<string, unknown> {
  return { latitude_e6: location.latitudeE6, longitude_e6: location.longitudeE6 }
}

/** Read a parsed JSON value, throwing InvalidOperationError unless it is a valid operation. */
export function operationFromJson(value: unknown): Operation {
  const json = readVersionedObject('operation', value, [
    'format_version',
    'id',
    'timestamp',
    'author',
    'change',
  ])
  const operation: Operation = {
    id: readId('id', json.id),
    timestamp: readTimestamp('timestamp', json.timestamp),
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

/** Read a parsed JSON value, throwing InvalidOperationError unless it is a valid snapshot. */
export function snapshotFromJson(value: unknown): Snapshot {
  const json = readVersionedObject('snapshot', value, [
    'format_version',
    'version_vector',
    'latest_timestamp',
    'operations',
  ])
  if (!Array.isArray(json.operations)) {
    throw new InvalidOperationError('a snapshot needs a list of operations')
  }
  const snapshot: Snapshot = {
    versionVector: readVersionVector(json.version_vector),
    latestTimestamp: readTimestamp('latest_timestamp', json.latest_timestamp),
    operations: json.operations.map(operationFromJson),
  }
  requireLoadable(snapshot)
  return snapshot
}

function requireLoadable({ versionVector, operations }: Snapshot): void {
  // A reference may be missing altogether, if what it refers to no longer matters.
  const later = new Set(operations.map(({ id }) => idKey(id)))
  if (later.size < operations.length) {
    throw new InvalidOperationError('a snapshot can hold an operation only once')
  }
  for (const { id, change } of operations) {
    if (id.seq > (versionVector[id.replicaId] ?? 0)) {
      throw new InvalidOperationError('a snapshot must cover the operations it holds')
    }
    if (references(change).some((reference) => later.has(idKey(reference)))) {
      throw new InvalidOperationError('a snapshot must hold operations in an order to apply')
    }
    later.delete(idKey(id))
  }
}

function readVersionVector(value: unknown): Record<string, number> {
  // The keys of an array would pass for replica IDs.
  if (!isObject(value) || Array.isArray(value)) {
    throw new InvalidOperationError('version_vector must be an object')
  }
  return Object.fromEntries(
    Object.entries(value).map(([replicaId, seq]) => [
      readHexId('replica_id', replicaId),
      readInteger('seq', seq, 1),
    ]),
  )
}

function readVersionedObject<Key extends string>(
  name: string,
  value: unknown,
  keys: readonly Key[],
): Record<Key, unknown> {
  // First, because a newer format may have a different shape.
  if (isObject(value)) readFormatVersion(value['format_version'])
  return readObject(name, value, keys)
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
      return { type, field, value: readTripFieldValue(field, json.value) }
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
    case 'add_stop': {
      const json = readObject('change', value, ['type', 'day', 'place'])
      return { type, day: readOptionalId('day', json.day), place: readPlace(json.place) }
    }
    case 'move_stop': {
      const json = readObject('change', value, ['type', 'stop', 'day', 'place'])
      return {
        type,
        stop: readId('stop', json.stop),
        day: readOptionalId('day', json.day),
        place: readPlace(json.place),
      }
    }
    case 'set_stop_field': {
      const json = readObject('change', value, ['type', 'stop', 'field', 'value'])
      const field = readOneOf('field', json.field, STOP_FIELDS)
      return {
        type,
        stop: readId('stop', json.stop),
        field,
        value: json.value === null ? null : readStopFieldValue(field, json.value),
      }
    }
    case 'set_stop_location': {
      const json = readObject('change', value, ['type', 'stop', 'location'])
      return {
        type,
        stop: readId('stop', json.stop),
        location: json.location === null ? null : readLocation(json.location),
      }
    }
    case 'set_vote': {
      const json = readObject('change', value, ['type', 'stop', 'value'])
      return { type, stop: readId('stop', json.stop), value: readVote(json.value) }
    }
    case 'delete_stop':
    case 'restore_stop': {
      const json = readObject('change', value, ['type', 'stop'])
      return { type, stop: readId('stop', json.stop) }
    }
    default:
      throw new InvalidOperationError('unknown change type')
  }
}

function readTripFieldValue(field: TripField, value: unknown): string {
  const text = readText(field, value)
  if (field === 'start_date' && !isCalendarDate(text)) {
    throw new InvalidOperationError('start_date must be a YYYY-MM-DD date')
  }
  return text
}

function readStopFieldValue(field: StopField, value: unknown): string {
  const text = readText(field, value)
  if (field === 'time' && !TIME.test(text)) {
    throw new InvalidOperationError('time must be an HH:MM time')
  }
  if (field === 'link' && !LINK_START.test(text)) {
    throw new InvalidOperationError('link must start with http:// or https://')
  }
  return text
}

function readText(name: string, value: unknown): string {
  if (typeof value !== 'string' || UNSTORABLE.test(value)) {
    throw new InvalidOperationError(`${name} must be text without NUL or lone surrogates`)
  }
  return value
}

function readVote(value: unknown): boolean | null {
  if (value !== null && typeof value !== 'boolean') {
    throw new InvalidOperationError('a vote must be true, false or null')
  }
  return value
}

function readLocation(value: unknown): Location {
  const json = readObject('location', value, ['latitude_e6', 'longitude_e6'])
  return {
    latitudeE6: readInteger('latitude_e6', json.latitude_e6, -90_000_000, 90_000_000),
    longitudeE6: readInteger('longitude_e6', json.longitude_e6, -180_000_000, 180_000_000),
  }
}

function readId(name: string, value: unknown): OperationId {
  const json = readObject(name, value, ['replica_id', 'seq'])
  return {
    replicaId: readHexId('replica_id', json.replica_id),
    seq: readInteger('seq', json.seq, 1),
  }
}

function readOptionalId(name: string, value: unknown): OperationId | null {
  return value === null ? null : readId(name, value)
}

function readTimestamp(name: string, value: unknown): Timestamp {
  const json = readObject(name, value, ['wall_ms', 'counter'])
  return {
    wallMs: readInteger('wall_ms', json.wall_ms, 0),
    counter: readInteger('counter', json.counter, 0),
  }
}

function readPlace(value: unknown): Place {
  const json = readObject('place', value, ['parent', 'side'])
  const parent = readOptionalId('parent', json.parent)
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

function readInteger(
  name: string,
  value: unknown,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new InvalidOperationError(`${name} must be an integer from ${minimum} to ${maximum}`)
  }
  return value
}
