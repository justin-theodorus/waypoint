import { idKey, type OperationId, type Revision, type Trip } from '@waypoint/core'
import { MAX_TRAVELLERS } from '@/limits'
import type { TripSync } from '@/trip/TripSync'

export interface TravellerChange {
  readonly name?: string
  readonly member?: string | null
}

const has = (all: readonly { readonly id: OperationId }[], id: OperationId) =>
  all.some((each) => idKey(each.id) === idKey(id))

const hasExpense = (trip: Trip, expense: OperationId) => has(trip.expenses, expense)
const hasTraveller = (trip: Trip, traveller: OperationId) => has(trip.travellers, traveller)

/**
 * Everything that the board can change about travellers and expenses. Each returns whether it was
 * saved, also if someone else had just made it needless.
 */
export const expenseChanges = (sync: TripSync) => ({
  addTraveller: (name: string) =>
    sync.change((replica, nowMs) => {
      if (replica.trip().travellers.length < MAX_TRAVELLERS) replica.addTraveller(name, { nowMs })
    }),

  changeTraveller: (traveller: OperationId, { name, member }: TravellerChange) =>
    sync.change((replica, nowMs) => {
      if (name !== undefined) replica.setTravellerName(traveller, name, { nowMs })
      if (member !== undefined) replica.setTravellerMember(traveller, member, { nowMs })
    }),

  removeTraveller: (traveller: OperationId) =>
    sync.change((replica, nowMs) => {
      if (hasTraveller(replica.trip(), traveller)) replica.deleteTraveller(traveller, { nowMs })
    }),

  restoreTraveller: (traveller: OperationId) =>
    sync.change((replica, nowMs) => {
      const trip = replica.trip()
      if (hasTraveller(trip, traveller) || trip.travellers.length >= MAX_TRAVELLERS) return
      replica.restoreTraveller(traveller, { nowMs })
    }),

  addExpense: (revision: Revision) =>
    sync.change((replica, nowMs) => replica.addExpense(revision, { nowMs })),

  correctExpense: (expense: OperationId, revision: Revision) =>
    sync.change((replica, nowMs) => replica.correctExpense(expense, revision, { nowMs })),

  deleteExpense: (expense: OperationId) =>
    sync.change((replica, nowMs) => {
      if (hasExpense(replica.trip(), expense)) replica.deleteExpense(expense, { nowMs })
    }),

  restoreExpense: (expense: OperationId) =>
    sync.change((replica, nowMs) => {
      if (!hasExpense(replica.trip(), expense)) replica.restoreExpense(expense, { nowMs })
    }),
})
