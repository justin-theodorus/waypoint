import type { Change, Deleted, Operation, OperationId, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { describeRevision } from '@/expenses/expenseText'
import { findRestorable, type NamedRestorable } from '@/history/findRestorable'
import { type Names, namesOn } from '@/history/names'
import { findReplacements } from '@/history/replacements'
import { type ChangeWords, describeChange } from '@/trip/changeText'
import type { NameOf } from '@/trip/MemberNames'
import { isSameId } from '@/trip/places'

/** One change as history shows it. */
export interface HistoryEntry {
  readonly key: string
  readonly author: string
  readonly wallMs: number
  /** What the author did, to follow their name. */
  readonly action: string
  /** What they set something to, or null if they did not or if they cleared it. */
  readonly value: string | null
  /** More about it. */
  readonly note: string | null
  /** The later change that gave the same thing another value, if one did. */
  readonly replacement: Replacement | null
  /** What an editor can bring back here, and what to call that. */
  readonly restorable: NamedRestorable | null
}

export interface Replacement {
  readonly author: string
  readonly wallMs: number
  /** Null if it was cleared. */
  readonly value: string | null
}

interface Context {
  readonly trip: Trip
  readonly deleted: Deleted
  readonly names: Names
  readonly nameOf: NameOf
}

interface Options extends Omit<Context, 'names'> {
  readonly userId: string
  /** Whether there are operations before these. */
  readonly hasOlder: boolean
}

/**
 * Put operations into words, newest first as they come.
 *
 * They must have none missing after the last, because what replaced a value is looked up in them.
 * Names and day numbers are those of the trip now.
 */
export function describeHistory(
  operations: readonly Operation[],
  { trip, deleted, userId, nameOf, hasOlder }: Options,
): HistoryEntry[] {
  const context = { trip, deleted, nameOf, names: namesOn(trip, deleted, userId) }
  const replacements = findReplacements(operations)
  const byId = new Map(operations.map((operation) => [idKey(operation.id), operation]))

  return operations.flatMap((operation, index) => {
    const { id, author, timestamp, change } = operation
    // The entry for adding the stop shows it.
    if (isFirstName(operation)) return []
    if (isSameRun(operations[index - 1], operation)) return []
    const firstName = change.type === 'add_stop' ? byId.get(nextKey(id)) : undefined
    const valued = firstName && isFirstName(firstName) ? firstName : operation
    const replacedBy = replacements.get(idKey(valued.id))
    const isSuperseded = replacedBy !== undefined
    const { action, value } = describeChange(operation, wordsFor(operation, valued, context))
    const count = countRun(operations, index)
    const isCut = hasOlder && index + count === operations.length
    return [
      {
        key: idKey(id),
        author,
        wallMs: timestamp.wallMs,
        action: change.type === 'add_day' ? describeAddedDays(count, isCut, action) : action,
        value,
        note: isSuperseded ? null : describeDeleted(change, context),
        replacement:
          replacedBy && hasValue(replacedBy.change) ? toReplacement(replacedBy, context) : null,
        restorable: findRestorable(valued, isSuperseded, context),
      },
    ]
  })
}

const toReplacement = (operation: Operation, context: Context): Replacement => ({
  author: operation.author,
  wallMs: operation.timestamp.wallMs,
  value: describeChange(operation, wordsFor(operation, operation, context)).value,
})

/** `valued` holds the value, which for a new stop is the operation that named it. */
function wordsFor(
  { id, change }: Operation,
  valued: Operation,
  { names, nameOf }: Context,
): ChangeWords {
  // Those say so themselves.
  const mark = (thing: OperationId, label: string) =>
    hasValue(change) && names.isDeleted(thing) ? label : ''
  const firstName =
    change.type === 'add_stop' && valued.change.type === 'set_stop_field'
      ? valued.change.value
      : null
  const whichDay = (day: OperationId) =>
    names.isDeleted(day) ? ', now deleted' : `, now ${names.day(day)}`
  return {
    stop: (stop) =>
      firstName !== null && isSameId(stop, id)
        ? firstName
        : `${names.stop(stop)}${mark(stop, ' (deleted)')}`,
    traveller: (traveller) => `${names.traveller(traveller)}${mark(traveller, ' (removed)')}`,
    expense: (expense) => `${names.expense(expense)}${mark(expense, ' (deleted)')}`,
    labelOf: names.labelOf,
    member: nameOf,
    day: names.day,
    whichDay,
    movedDay: (day) => `a day${whichDay(day)}`,
    deletedDay: () => 'a day',
  }
}

const hasValue = ({ type }: Change) => !type.startsWith('delete_') && !type.startsWith('restore_')

/** What would help someone decide whether to restore it. */
function describeDeleted(change: Change, { deleted, names }: Context): string | null {
  switch (change.type) {
    case 'delete_day': {
      const day = deleted.days.find(({ id }) => isSameId(id, change.day))
      const stops = day?.stops.map(({ id }) => names.stop(id)).join(', ')
      return stops ? `Its stops are in Ideas: ${stops}` : null
    }
    case 'delete_expense': {
      const expense = deleted.expenses.find(({ id }) => isSameId(id, change.expense))
      return expense ? describeRevision(expense.revision, names.labelOf) : null
    }
    default:
      return null
  }
}

function describeAddedDays(count: number, isCut: boolean, one: string): string {
  if (isCut) return 'added several days'
  return count === 1 ? one : `added ${count} days`
}

const nextKey = ({ replicaId, seq }: OperationId) => idKey({ replicaId, seq: seq + 1 })

/** Whether this names a stop that the same replica added just before. */
const isFirstName = ({ id, change }: Operation) =>
  change.type === 'set_stop_field' && change.field === 'name' && nextKey(change.stop) === idKey(id)

/** Whether both added a day in one go, as creating a trip does. */
const isSameRun = (a: Operation | undefined, b: Operation | undefined) =>
  a?.change.type === 'add_day' &&
  b?.change.type === 'add_day' &&
  a.id.replicaId === b.id.replicaId &&
  a.timestamp.wallMs === b.timestamp.wallMs

/** How many days were added in one go with this one, itself included. */
function countRun(operations: readonly Operation[], start: number): number {
  let end = start + 1
  while (isSameRun(operations[end - 1], operations[end])) end += 1
  return end - start
}
