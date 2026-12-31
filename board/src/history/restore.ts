import type { Location, OperationId, Revision, Trip } from '@waypoint/core'
import { expenseChanges, type TravellerChange } from '@/expenses/expenseChanges'
import { MAX_DAYS, MAX_STOPS, MAX_TRAVELLERS } from '@/limits'
import { allStops, isSameId } from '@/trip/places'
import { type FieldChange, stopChanges } from '@/trip/stopChanges'
import { type TripFieldChange, tripChanges } from '@/trip/tripChanges'
import type { TripSync } from '@/trip/TripSync'

export type DeletedType = 'day' | 'stop' | 'traveller' | 'expense'

/** Something deleted, or an earlier value, that can be brought back. */
export type Restorable =
  | { readonly type: DeletedType; readonly id: OperationId }
  | { readonly type: 'trip-field'; readonly change: TripFieldChange }
  | { readonly type: 'stop-field'; readonly stop: OperationId; readonly change: FieldChange }
  | { readonly type: 'stop-location'; readonly stop: OperationId; readonly location: Location }
  | {
      readonly type: 'traveller-change'
      readonly traveller: OperationId
      readonly change: TravellerChange
    }
  | { readonly type: 'revision'; readonly expense: OperationId; readonly revision: Revision }

/** Whether the size limits let this come back. */
export function hasRoomFor(trip: Trip, { type }: Restorable): boolean {
  if (type === 'day') return trip.days.length < MAX_DAYS
  if (type === 'stop') return allStops(trip).length < MAX_STOPS
  if (type === 'traveller') return trip.travellers.length < MAX_TRAVELLERS
  return true
}

/** Bring something back with an ordinary change. Returns whether that was saved. */
export async function restore(sync: TripSync, restorable: Restorable): Promise<boolean> {
  switch (restorable.type) {
    case 'day':
      return (await tripChanges(sync).restoreDay(restorable.id)) !== null
    case 'stop':
      return sync.change((replica, nowMs) => {
        // Someone else may have just restored it.
        if (!replica.deleted().stops.some(({ id }) => isSameId(id, restorable.id))) return
        replica.restoreStop(restorable.id, { nowMs })
      })
    case 'traveller':
      return expenseChanges(sync).restoreTraveller(restorable.id)
    case 'expense':
      return expenseChanges(sync).restoreExpense(restorable.id)
    case 'trip-field':
      return tripChanges(sync).setFields([restorable.change])
    case 'stop-field':
      return stopChanges(sync).setFields(restorable.stop, [restorable.change])
    case 'stop-location':
      return stopChanges(sync).setLocation(restorable.stop, restorable.location)
    case 'traveller-change':
      return expenseChanges(sync).changeTraveller(restorable.traveller, restorable.change)
    case 'revision':
      return expenseChanges(sync).correctExpense(restorable.expense, restorable.revision)
  }
}
