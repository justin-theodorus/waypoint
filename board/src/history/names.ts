import type { Deleted, Expense, OperationId, Stop, Traveller, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { expenseName } from '@/expenses/expenseText'
import { showTravellers, travellerName } from '@/expenses/travellers'
import { stopName } from '@/trip/stopName'

/** What to call the things that history mentions, by how the trip is now. */
export interface Names {
  /** The day as part of a sentence, with its number now, or Ideas if it is null. */
  readonly day: (day: OperationId | null) => string
  readonly stop: (stop: OperationId) => string
  readonly traveller: (traveller: OperationId) => string
  /** A traveller in the text of an expense. */
  readonly labelOf: (traveller: OperationId) => string
  readonly expense: (expense: OperationId) => string
  readonly isDeleted: (id: OperationId) => boolean
}

export function namesOn(trip: Trip, deleted: Deleted, userId: string): Names {
  const days = new Map(trip.days.map(({ id }, index) => [idKey(id), `Day ${index + 1}`]))
  const stops = byId([...trip.days.flatMap((day) => day.stops), ...trip.ideas, ...deleted.stops])
  const travellers = byId([...trip.travellers, ...deleted.travellers])
  const expenses = byId([...trip.expenses, ...deleted.expenses])
  const deletedIds = new Set(
    [...deleted.days, ...deleted.stops, ...deleted.travellers, ...deleted.expenses].map(({ id }) =>
      idKey(id),
    ),
  )
  return {
    day: (day) => (day ? (days.get(idKey(day)) ?? 'a deleted day') : 'Ideas'),
    stop: (id) => nameIn(stops, id, stopName, 'a stop'),
    traveller: (id) => nameIn(travellers, id, travellerName, 'a traveller'),
    // An earlier revision can have travellers that no expense on the trip has now.
    labelOf: showTravellers({ ...trip, removedTravellers: deleted.travellers }, userId).labelOf,
    expense: (id) => nameIn(expenses, id, ({ revision }) => expenseName(revision), 'an expense'),
    isDeleted: (id) => deletedIds.has(idKey(id)),
  }
}

function byId<Item extends Stop | Traveller | Expense>(items: readonly Item[]) {
  return new Map(items.map((item) => [idKey(item.id), item]))
}

function nameIn<Item>(
  items: ReadonlyMap<string, Item>,
  id: OperationId,
  nameOf: (item: Item) => string,
  unknown: string,
): string {
  const item = items.get(idKey(id))
  return item ? nameOf(item) : unknown
}
