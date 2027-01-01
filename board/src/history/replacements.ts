import type { Operation } from '@waypoint/core'
import { idKey } from '@waypoint/core'

/** The next later operation that decides the same thing, by the ID of the one it replaced. */
export function findReplacements(operations: readonly Operation[]): ReadonlyMap<string, Operation> {
  const later = new Map<string, Operation>()
  const replacements = new Map<string, Operation>()
  for (const operation of operations) {
    const key = decidedBy(operation)
    if (!key) continue
    const next = later.get(key)
    if (next) replacements.set(idKey(operation.id), next)
    later.set(key, operation)
  }
  return replacements
}

/** What an operation decides, as text that is equal for those that compete, or null if nothing. */
function decidedBy({ id, change }: Operation): string | null {
  switch (change.type) {
    case 'set_trip_field':
      return change.field
    case 'delete_day':
    case 'restore_day':
      return `${idKey(change.day)} deleted`
    case 'set_stop_field':
      return `${idKey(change.stop)} ${change.field}`
    case 'set_stop_location':
      return `${idKey(change.stop)} location`
    case 'delete_stop':
    case 'restore_stop':
      return `${idKey(change.stop)} deleted`
    case 'add_traveller':
      return `${idKey(id)} name`
    case 'set_traveller_name':
      return `${idKey(change.traveller)} name`
    case 'set_traveller_member':
      return `${idKey(change.traveller)} member`
    case 'delete_traveller':
    case 'restore_traveller':
      return `${idKey(change.traveller)} deleted`
    case 'add_expense':
      return `${idKey(id)} revision`
    case 'correct_expense':
      return `${idKey(change.expense)} revision`
    case 'delete_expense':
    case 'restore_expense':
      return `${idKey(change.expense)} deleted`
    // Where something was is not a value to bring back, and a vote belongs to its voter.
    case 'add_day':
    case 'move_day':
    case 'add_stop':
    case 'move_stop':
    case 'set_vote':
      return null
  }
}
