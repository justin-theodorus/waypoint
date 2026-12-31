import type {
  Change,
  Operation,
  OperationId,
  Replica,
  Revision,
  StopField,
  TripField,
} from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { formatDate } from '@/dates'

/** One change that someone made, in words. */
export interface DescribedChange {
  readonly wallMs: number
  readonly action: string
  /** What they set something to, or null if there is nothing to say or if they cleared it. */
  readonly value: string | null
}

const TRIP_FIELD_NAMES: Record<TripField, string> = {
  name: 'the name of the trip',
  destination: 'the destination',
  start_date: 'the start date',
}
const STOP_FIELD_NAMES: Record<StopField, string> = {
  name: 'the name',
  time: 'the time',
  notes: 'the notes',
  link: 'the link',
}
const DEGREE_E6 = 1_000_000
const LIST = new Intl.ListFormat('en')

/**
 * Put changes that the group will not see into words, oldest first as they come.
 *
 * Days have the numbers that the group sees, and new ones those that they had here. Everything else
 * has the name that it had when the change was made.
 */
export function describeChanges(
  operations: readonly Operation[],
  /** The trip without them, and with them. */
  { accepted, all }: { accepted: Replica; all: Replica },
): DescribedChange[] {
  const days: Days = { accepted: dayNumbers(accepted), all: dayNumbers(all) }
  const names = new Map(accepted.snapshot().operations.flatMap(namesGivenBy))
  return operations.flatMap((operation, index) => {
    const next = operations[index + 1]
    // The entry for adding the stop shows it.
    if (isFirstName(operation, operations[index - 1])) return []
    const isNew = operation.change.type.startsWith('add_')
    const given = next && isFirstName(next, operation) ? [next] : [operation]
    const learnNames = () => {
      for (const [id, name] of given.flatMap(namesGivenBy)) names.set(id, name)
    }
    if (isNew) learnNames()
    const [action, value = null] = describe(operation, days, names)
    // Something that is renamed goes by its old name here.
    if (!isNew) learnNames()
    return [{ wallMs: operation.timestamp.wallMs, action, value }]
  })
}

type Names = ReadonlyMap<string, string>

interface Days {
  readonly accepted: ReadonlyMap<string, number>
  readonly all: ReadonlyMap<string, number>
}

function describe(
  { id, change }: Operation,
  days: Days,
  names: Names,
): [action: string, value?: string | null] {
  const nameOf = (thing: OperationId, unknown: string) => names.get(idKey(thing)) ?? unknown
  const stop = (stopId: OperationId) => nameOf(stopId, 'a stop')
  const traveller = (travellerId: OperationId) => nameOf(travellerId, 'a traveller')
  const expense = (expenseId: OperationId) => nameOf(expenseId, 'an expense')
  const set = (what: string, value: string | null): [string, string | null] => [
    value === null ? `Removed ${what}` : `Changed ${what}`,
    value,
  ]

  switch (change.type) {
    case 'set_trip_field':
      return set(TRIP_FIELD_NAMES[change.field], tripFieldValue(change))
    case 'add_day':
      return [`Added a day${asDay(id, days)}`]
    case 'move_day': {
      const from = days.accepted.get(idKey(change.day))
      const to = days.all.get(idKey(change.day))
      const target = from === undefined || to === undefined || from === to ? '' : ` to Day ${to}`
      return [`Moved ${dayName(change.day, days)}${target}`]
    }
    case 'delete_day':
      return [`Deleted ${dayName(change.day, days)}`]
    case 'restore_day':
      return [`Restored a deleted day${asDay(change.day, days)}`]
    case 'add_stop':
      return [`Added ${stop(id)} to ${dayName(change.day, days)}`]
    case 'move_stop':
      return [`Moved ${stop(change.stop)} to ${dayName(change.day, days)}`]
    case 'set_stop_field':
      return set(`${STOP_FIELD_NAMES[change.field]} of ${stop(change.stop)}`, change.value)
    case 'set_stop_location': {
      const { location } = change
      const value =
        location && `${location.latitudeE6 / DEGREE_E6}, ${location.longitudeE6 / DEGREE_E6}`
      return set(`the location of ${stop(change.stop)}`, value)
    }
    case 'set_vote':
      return [`${describeVote(change.value)} ${stop(change.stop)}`]
    case 'delete_stop':
      return [`Deleted ${stop(change.stop)}`]
    case 'restore_stop':
      return [`Restored ${stop(change.stop)}`]
    case 'add_traveller':
      return [`Added the traveller ${traveller(id)}`]
    case 'set_traveller_name':
      return set(`the name of ${traveller(change.traveller)}`, change.name)
    case 'set_traveller_member':
      return change.member === null
        ? [`Unlinked ${traveller(change.traveller)} from a member`]
        : [`Linked ${traveller(change.traveller)} to a member`]
    case 'delete_traveller':
      return [`Removed ${traveller(change.traveller)} from the travellers`]
    case 'restore_traveller':
      return [`Restored ${traveller(change.traveller)} to the travellers`]
    case 'add_expense':
      return [`Added the expense ${expense(id)}`, describeRevision(change.revision, traveller)]
    case 'correct_expense':
      return [
        `Corrected the expense ${expense(change.expense)}`,
        `${expenseName(change.revision)}: ${describeRevision(change.revision, traveller)}`,
      ]
    case 'delete_expense':
      return [`Deleted the expense ${expense(change.expense)}`]
    case 'restore_expense':
      return [`Restored the expense ${expense(change.expense)}`]
  }
}

function dayNumbers(replica: Replica): ReadonlyMap<string, number> {
  return new Map(replica.trip().days.map(({ id }, index) => [idKey(id), index + 1]))
}

/** The day as part of a sentence, or Ideas if it is null. */
function dayName(day: OperationId | null, days: Days): string {
  if (!day) return 'Ideas'
  const number = days.accepted.get(idKey(day))
  if (number !== undefined) return `Day ${number}`
  const newNumber = days.all.get(idKey(day))
  return newNumber === undefined ? 'a deleted day' : `the new Day ${newNumber}`
}

function asDay(day: OperationId, days: Days): string {
  const number = days.all.get(idKey(day))
  return number === undefined ? '' : ` as Day ${number}`
}

const tripFieldValue = ({ field, value }: Extract<Change, { type: 'set_trip_field' }>) =>
  field === 'start_date' ? formatDate(value) : value

function describeVote(value: boolean | null): string {
  if (value === null) return 'Took back the vote on'
  return value ? 'Voted yes on' : 'Voted no on'
}

const expenseName = ({ description }: Revision) => description.trim() || 'Unnamed expense'

function describeRevision(
  { amount, currency, payer, split }: Revision,
  traveller: (id: OperationId) => string,
): string {
  const paid = `${formatMoney(amount, currency)}, paid by ${traveller(payer)}`
  if (split.type === 'equal') {
    const names = LIST.format(split.travellers.map(traveller))
    return split.travellers.length === 1
      ? `${paid} for ${names}`
      : `${paid}, split equally between ${names}`
  }
  const shares = split.shares.map(
    (share) => `${traveller(share.traveller)} ${formatMoney(share.amount, currency)}`,
  )
  return `${paid}, split by exact amounts: ${LIST.format(shares)}`
}

function formatMoney(amount: number, currency: string): string {
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency })
  return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 0))
}

/** The stop, traveller or expense that an operation names, by its ID. */
function namesGivenBy({ id, change }: Operation): [key: string, name: string][] {
  switch (change.type) {
    case 'set_stop_field':
      return change.field === 'name' ? [[idKey(change.stop), change.value ?? 'Unnamed stop']] : []
    case 'add_traveller':
      return [[idKey(id), change.name]]
    case 'set_traveller_name':
      return [[idKey(change.traveller), change.name]]
    case 'add_expense':
      return [[idKey(id), expenseName(change.revision)]]
    case 'correct_expense':
      return [[idKey(change.expense), expenseName(change.revision)]]
    default:
      return []
  }
}

/** Whether this names a stop that was added directly before it. */
const isFirstName = ({ change }: Operation, previous: Operation | undefined) =>
  previous?.change.type === 'add_stop' &&
  change.type === 'set_stop_field' &&
  change.field === 'name' &&
  idKey(change.stop) === idKey(previous.id)
