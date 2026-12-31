import type { OperationId, Replica, Trip, TripField } from '@waypoint/core'
import { MAX_DAYS } from '@/limits'
import { type DayLanding, otherDays } from '@/trip/dayMoves'
import { indexBelow, isSameId } from '@/trip/places'
import type { TripSync } from '@/trip/TripSync'

export interface TripFieldChange {
  readonly field: TripField
  readonly value: string
}

export const hasDay = (trip: Trip, day: OperationId) =>
  trip.days.some(({ id }) => isSameId(id, day))

/**
 * Make a change to the days, and return the day it was made to once it is saved.
 *
 * Null if it could not be saved, or if someone else has just made it impossible or needless.
 */
async function changeDay(
  sync: TripSync,
  make: (replica: Replica, trip: Trip, nowMs: number) => OperationId | null,
): Promise<OperationId | null> {
  let changed: OperationId | null = null
  const isSaved = await sync.change((replica, nowMs) => {
    changed = make(replica, replica.trip(), nowMs)
  })
  return isSaved ? changed : null
}

/**
 * Everything that the board can change about a trip itself and its days.
 *
 * As in stopChanges, places are worked out in the replica.
 */
export const tripChanges = (sync: TripSync) => ({
  /** Returns whether it was saved. */
  setFields: (changes: readonly TripFieldChange[]) =>
    sync.change((replica, nowMs) => {
      for (const { field, value } of changes) replica.setTripField(field, value, { nowMs })
    }),

  /** Add a day before another one, or last if that is null. */
  addDay: (before: OperationId | null) =>
    changeDay(sync, (replica, { days }, nowMs) => {
      const index = before ? days.findIndex(({ id }) => isSameId(id, before)) : days.length
      if (index < 0 || days.length >= MAX_DAYS) return null
      return replica.addDay({ after: days[index - 1]?.id ?? null, nowMs }).id
    }),

  moveDay: (day: OperationId, landing: DayLanding) =>
    changeDay(sync, (replica, trip, nowMs) => {
      if (!hasDay(trip, day)) return null
      const others = otherDays(trip, day)
      const after = others[indexBelow(others, landing) - 1]?.id ?? null
      replica.moveDay(day, { after, nowMs })
      return day
    }),

  deleteDay: (day: OperationId) =>
    changeDay(sync, (replica, trip, nowMs) => {
      if (!hasDay(trip, day)) return null
      replica.deleteDay(day, { nowMs })
      return day
    }),

  restoreDay: (day: OperationId) =>
    changeDay(sync, (replica, trip, nowMs) => {
      if (hasDay(trip, day) || trip.days.length >= MAX_DAYS) return null
      replica.restoreDay(day, { nowMs })
      return day
    }),
})
