import type { Operation, OperationId, Replica } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { expenseName } from '@/expenses/expenseText'
import { travellerName } from '@/expenses/travellers'
import { type ChangeText, type ChangeWords, describeChange } from '@/trip/changeText'

/** One change that someone made, in words. */
export interface DescribedChange extends ChangeText {
  readonly wallMs: number
}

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
    const { action, value } = describeChange(operation, wordsFor(days, names))
    // Something that is renamed goes by its old name here.
    if (!isNew) learnNames()
    return [{ wallMs: operation.timestamp.wallMs, action: capitalize(action), value }]
  })
}

type Names = ReadonlyMap<string, string>

interface Days {
  readonly accepted: ReadonlyMap<string, number>
  readonly all: ReadonlyMap<string, number>
}

function wordsFor(days: Days, names: Names): ChangeWords {
  const nameOf = (thing: OperationId, unknown: string) => names.get(idKey(thing)) ?? unknown
  const traveller = (id: OperationId) => nameOf(id, 'a traveller')
  return {
    stop: (id) => nameOf(id, 'a stop'),
    traveller,
    expense: (id) => nameOf(id, 'an expense'),
    labelOf: traveller,
    member: () => null,
    day: (id) => dayName(id, days),
    whichDay: (id) => asDay(id, days),
    movedDay: (id) => {
      const from = days.accepted.get(idKey(id))
      const to = days.all.get(idKey(id))
      const target = from === undefined || to === undefined || from === to ? '' : ` to Day ${to}`
      return `${dayName(id, days)}${target}`
    },
    deletedDay: (id) => dayName(id, days),
  }
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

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

/** The stop, traveller or expense that an operation names, by its ID. */
function namesGivenBy({ id, change }: Operation): [key: string, name: string][] {
  switch (change.type) {
    case 'set_stop_field':
      return change.field === 'name' ? [[idKey(change.stop), change.value ?? 'Unnamed stop']] : []
    case 'add_traveller':
      return [[idKey(id), travellerName(change)]]
    case 'set_traveller_name':
      return [[idKey(change.traveller), travellerName(change)]]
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
