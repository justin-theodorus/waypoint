import type { OperationId, Trip, TripField } from '@waypoint/core'
import { MAX_DAYS } from '@/limits'
import { type DayLanding, otherDays } from '@/trip/dayMoves'
import { indexBelow, isSameId } from '@/trip/places'
import type { TripSync } from '@/trip/TripSync'

export interface TripFieldChange {
  readonly field: TripField
  readonly value: string
}

const hasDay = (trip: Trip, day: OperationId) => trip.days.some(({ id }) => isSameId(id, day))

/**
 * Everything that the board can change about a trip itself and its days.
 *
 * Each returns whether it was saved. As in stopChanges, places are worked out in the replica. What
 * someone else has just made impossible is left out.
 */
export const tripChanges = (sync: TripSync) => ({
  setFields: (changes: readonly TripFieldChange[]) =>
    sync.change((replica, nowMs) => {
      for (const { field, value } of changes) replica.setTripField(field, value, { nowMs })
    }),

  /** Add a day before another one, or last if that is null. Returns its ID if it was added. */
  addDay: async (before: OperationId | null): Promise<OperationId | null> => {
    const added: OperationId[] = []
    const isSaved = await sync.change((replica, nowMs) => {
      const { days } = replica.trip()
      const index = before ? days.findIndex(({ id }) => isSameId(id, before)) : days.length
      if (index < 0 || days.length >= MAX_DAYS) return
      added.push(replica.addDay({ after: days[index - 1]?.id ?? null, nowMs }).id)
    })
    return (isSaved && added[0]) || null
  },

  moveDay: (day: OperationId, landing: DayLanding) =>
    sync.change((replica, nowMs) => {
      const trip = replica.trip()
      if (!hasDay(trip, day)) return
      const others = otherDays(trip, day)
      const after = others[indexBelow(others, landing) - 1]?.id ?? null
      replica.moveDay(day, { after, nowMs })
    }),

  deleteDay: (day: OperationId) =>
    sync.change((replica, nowMs) => {
      if (hasDay(replica.trip(), day)) replica.deleteDay(day, { nowMs })
    }),

  restoreDay: (day: OperationId) =>
    sync.change((replica, nowMs) => {
      const trip = replica.trip()
      if (!hasDay(trip, day) && trip.days.length < MAX_DAYS) replica.restoreDay(day, { nowMs })
    }),
})
