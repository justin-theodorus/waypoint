import type {
  Location,
  Operation,
  OperationId,
  Revision,
  StopField,
  Trip,
  TripField,
} from '@waypoint/core'
import type { TravellerChange } from '@/expenses/expenseChanges'
import { isSameRevision } from '@/expenses/expenseDraft'
import type { Names } from '@/history/names'
import type { DeletedType, Restorable } from '@/history/restore'
import { STOP_FIELD_NAMES, TRIP_FIELD_NAMES } from '@/trip/changeText'
import { findStop, isSameId } from '@/trip/places'

export interface NamedRestorable {
  readonly name: string
  readonly what: Restorable
}

/** What an editor can bring back from an operation, given whether a later one replaced it. */
export function findRestorable(
  { id, change }: Operation,
  isSuperseded: boolean,
  { trip, names }: { trip: Trip; names: Names },
): NamedRestorable | null {
  /** Only the last deletion offers it, and only until the restore, which may still be pending. */
  const undelete = (type: DeletedType, deletedId: OperationId, name: string) =>
    !isSuperseded && names.isDeleted(deletedId) ? { name, what: { type, id: deletedId } } : null

  switch (change.type) {
    case 'delete_day':
      return undelete('day', change.day, 'the day')
    case 'delete_stop':
      return undelete('stop', change.stop, names.stop(change.stop))
    case 'delete_traveller':
      return undelete('traveller', change.traveller, names.traveller(change.traveller))
    case 'delete_expense':
      return undelete('expense', change.expense, names.expense(change.expense))
  }

  if (!isSuperseded) return null
  switch (change.type) {
    case 'set_trip_field':
      if (tripField(trip, change.field) === change.value) return null
      return { name: TRIP_FIELD_NAMES[change.field], what: { type: 'trip-field', change } }
    case 'set_stop_field':
      return earlierField(trip, names, change)
    case 'set_stop_location':
      return earlierLocation(trip, names, change)
    case 'add_traveller':
      return earlierTraveller(trip, names, id, { name: change.name })
    case 'set_traveller_name':
      return earlierTraveller(trip, names, change.traveller, { name: change.name })
    case 'set_traveller_member':
      if (change.member === null) return null
      return earlierTraveller(trip, names, change.traveller, { member: change.member })
    case 'add_expense':
      return earlierRevision(trip, names, id, change.revision)
    case 'correct_expense':
      return earlierRevision(trip, names, change.expense, change.revision)
    default:
      return null
  }
}

function earlierField(
  trip: Trip,
  names: Names,
  { stop, field, value }: { stop: OperationId; field: StopField; value: string | null },
): NamedRestorable | null {
  const now = findStop(trip, stop)
  if (!now || value === null || now[field] === value) return null
  return {
    name: `${STOP_FIELD_NAMES[field]} of ${names.stop(stop)}`,
    what: { type: 'stop-field', stop, change: { field, value } },
  }
}

function earlierLocation(
  trip: Trip,
  names: Names,
  { stop, location }: { stop: OperationId; location: Location | null },
): NamedRestorable | null {
  const now = findStop(trip, stop)
  if (!now || !location || isSamePoint(now.location, location)) return null
  return {
    name: `the location of ${names.stop(stop)}`,
    what: { type: 'stop-location', stop, location },
  }
}

function earlierTraveller(
  trip: Trip,
  names: Names,
  traveller: OperationId,
  change: TravellerChange,
): NamedRestorable | null {
  const now = trip.travellers.find(({ id }) => isSameId(id, traveller))
  if (!now || now.name === change.name || now.member === change.member) return null
  const what = change.name === undefined ? 'the member' : 'the name'
  return {
    name: `${what} of ${names.traveller(traveller)}`,
    what: { type: 'traveller-change', traveller, change },
  }
}

function earlierRevision(
  trip: Trip,
  names: Names,
  expense: OperationId,
  revision: Revision,
): NamedRestorable | null {
  const now = trip.expenses.find(({ id }) => isSameId(id, expense))
  if (!now || isSameRevision(now.revision, revision)) return null
  return {
    name: `an earlier version of ${names.expense(expense)}`,
    what: { type: 'revision', expense, revision },
  }
}

const tripField = (trip: Trip, field: TripField) =>
  field === 'start_date' ? trip.startDate : trip[field]

const isSamePoint = (a: Location | null, b: Location) =>
  a?.latitudeE6 === b.latitudeE6 && a.longitudeE6 === b.longitudeE6
