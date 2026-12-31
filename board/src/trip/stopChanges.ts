import type { OperationId, StopField } from '@waypoint/core'
import { findStop, isSameId, type Landing, otherStops, resolveLanding } from '@/trip/places'
import type { TripSync } from '@/trip/TripSync'

export interface FieldChange {
  readonly field: StopField
  readonly value: string | null
}

/**
 * Everything that the board can change about the stops of a trip. Each returns whether it was saved.
 *
 * Places are worked out in the replica, because what is shown may lack a change still being saved.
 */
export const stopChanges = (sync: TripSync) => ({
  /** Add a stop below the others on a day, or in Ideas if someone has just deleted the day. */
  add: (day: OperationId, name: string) =>
    sync.change((replica, nowMs) => {
      const { days, ideas } = replica.trip()
      const shown = days.find(({ id }) => isSameId(id, day))
      const after = (shown?.stops ?? ideas).at(-1)?.id ?? null
      const stop = replica.addStop({ day: shown?.id ?? null, after, nowMs })
      replica.setStopField(stop.id, 'name', name, { nowMs })
    }),

  /** Move a stop, unless someone has just deleted it or the day it is to land on. */
  move: (stop: OperationId, landing: Landing) =>
    sync.change((replica, nowMs) => {
      const trip = replica.trip()
      const spot = resolveLanding(trip, stop, landing)
      if (!spot || !findStop(trip, stop)) return
      const above = otherStops(trip.days[spot.dayIndex], stop)[spot.index - 1]
      replica.moveStop(stop, { day: landing.day, after: above?.id ?? null, nowMs })
    }),

  setFields: (stop: OperationId, changes: readonly FieldChange[]) =>
    sync.change((replica, nowMs) => {
      for (const { field, value } of changes) replica.setStopField(stop, field, value, { nowMs })
    }),

  delete: (stop: OperationId) =>
    sync.change((replica, nowMs) => replica.deleteStop(stop, { nowMs })),

  restore: (stop: OperationId) =>
    sync.change((replica, nowMs) => replica.restoreStop(stop, { nowMs })),
})
