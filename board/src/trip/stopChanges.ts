import type { OperationId, StopField } from '@waypoint/core'
import type { TripSync } from '@/trip/TripSync'

export interface FieldChange {
  readonly field: StopField
  readonly value: string | null
}

/** Everything that the board can change about the stops of a trip. */
export const stopChanges = (sync: TripSync) => ({
  add: (day: OperationId, after: OperationId | null, name: string) =>
    sync.change((replica, nowMs) => {
      const stop = replica.addStop({ day, after, nowMs })
      replica.setStopField(stop.id, 'name', name, { nowMs })
    }),

  move: (stop: OperationId, day: OperationId, after: OperationId | null) =>
    sync.change((replica, nowMs) => replica.moveStop(stop, { day, after, nowMs })),

  setFields: (stop: OperationId, changes: readonly FieldChange[]) =>
    sync.change((replica, nowMs) => {
      for (const { field, value } of changes) replica.setStopField(stop, field, value, { nowMs })
    }),

  delete: (stop: OperationId) =>
    sync.change((replica, nowMs) => replica.deleteStop(stop, { nowMs })),

  restore: (stop: OperationId) =>
    sync.change((replica, nowMs) => replica.restoreStop(stop, { nowMs })),
})
