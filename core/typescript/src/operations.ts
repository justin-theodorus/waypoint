export const FORMAT_VERSION = 1
/** In minor units. JavaScript can then add up 9,000 of the largest expenses exactly. */
export const MAX_AMOUNT = 1_000_000_000_000
/** How far ahead of the server's clock an operation may be (ADR 0001). */
const MAX_CLOCK_LEAD_MS = 60_000

export const TRIP_FIELDS = ['name', 'start_date', 'destination'] as const
export const STOP_FIELDS = ['name', 'time', 'notes', 'link'] as const
export const SIDES = ['left', 'right'] as const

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

/** Add a traveller, who takes the ID of this operation. */
export interface AddTraveller {
  readonly type: 'add_traveller'
  readonly name: string
}

export interface SetTravellerName {
  readonly type: 'set_traveller_name'
  readonly traveller: OperationId
  readonly name: string
}

/** Link a traveller to a member, by the ID of that user, or to nobody with null. */
export interface SetTravellerMember {
  readonly type: 'set_traveller_member'
  readonly traveller: OperationId
  readonly member: string | null
}

/** Take a traveller off the trip until restored (ADR 0003). Their expenses stay. */
export interface DeleteTraveller {
  readonly type: 'delete_traveller'
  readonly traveller: OperationId
}

/** Bring a deleted traveller back, with every change made to them meanwhile. */
export interface RestoreTraveller {
  readonly type: 'restore_traveller'
  readonly traveller: OperationId
}

/** Split an amount equally. Whoever has the lowest IDs carries the leftover units (ADR 0011). */
export interface EqualSplit {
  readonly type: 'equal'
  readonly travellers: readonly OperationId[]
}

/** What one traveller carries of an expense, in minor units. */
export interface Share {
  readonly traveller: OperationId
  readonly amount: number
}

/** Split an amount into shares, which must add up to it. */
export interface ExactSplit {
  readonly type: 'exact'
  readonly shares: readonly Share[]
}

export type Split = EqualSplit | ExactSplit

/** A complete statement of an expense, in whole minor units of a currency such as EUR. */
export interface Revision {
  readonly description: string
  readonly amount: number
  readonly currency: string
  readonly payer: OperationId
  readonly split: Split
}

/** Add an expense, which takes the ID of this operation. */
export interface AddExpense {
  readonly type: 'add_expense'
  readonly revision: Revision
}

/** Add a revision to an expense. Only the latest one counts. */
export interface CorrectExpense {
  readonly type: 'correct_expense'
  readonly expense: OperationId
  readonly revision: Revision
}

/** Take an expense off the trip and out of the balances until it is restored (ADR 0003). */
export interface DeleteExpense {
  readonly type: 'delete_expense'
  readonly expense: OperationId
}

/** Bring a deleted expense back, with the latest revision added to it. */
export interface RestoreExpense {
  readonly type: 'restore_expense'
  readonly expense: OperationId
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
  | AddTraveller
  | SetTravellerName
  | SetTravellerMember
  | DeleteTraveller
  | RestoreTraveller
  | AddExpense
  | CorrectExpense
  | DeleteExpense
  | RestoreExpense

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
/** Whether the server would refuse the operation at this time by its clock. */
export function isTooFarAhead({ timestamp }: Operation, serverMs: number): boolean {
  return timestamp.wallMs > serverMs + MAX_CLOCK_LEAD_MS
}

export function nextTimestamp(latest: Timestamp, nowMs: number): Timestamp {
  if (nowMs > latest.wallMs) return { wallMs: nowMs, counter: 0 }
  if (latest.counter < Number.MAX_SAFE_INTEGER) {
    return { wallMs: latest.wallMs, counter: latest.counter + 1 }
  }
  return { wallMs: latest.wallMs + 1, counter: 0 }
}

function travellersInSplit(split: Split): readonly OperationId[] {
  return split.type === 'equal' ? split.travellers : split.shares.map((share) => share.traveller)
}

/** Everyone who is part of an expense. The payer can be there twice. */
export function travellersIn({ payer, split }: Revision): OperationId[] {
  return [payer, ...travellersInSplit(split)]
}

/** Whether one traveller paid entirely for another. */
export function isRepayment({ payer, split }: Revision): boolean {
  const [only, ...others] = travellersInSplit(split)
  return only !== undefined && others.length === 0 && idKey(only) !== idKey(payer)
}

/** The operations that must be here before this change can be applied. */
export function references(change: Change): OperationId[] {
  switch (change.type) {
    case 'set_trip_field':
    case 'add_traveller':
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
    case 'set_traveller_name':
    case 'set_traveller_member':
    case 'delete_traveller':
    case 'restore_traveller':
      return [change.traveller]
    case 'add_expense':
      return travellersIn(change.revision)
    case 'correct_expense':
      return [change.expense, ...travellersIn(change.revision)]
    case 'delete_expense':
    case 'restore_expense':
      return [change.expense]
  }
}

function placeReferences(place: Place): OperationId[] {
  return optionalReference(place.parent)
}

function optionalReference(id: OperationId | null): OperationId[] {
  return id ? [id] : []
}
