import type { Day, OperationId, Trip } from '@waypoint/core'
import { indexBelow, isSameId } from '@/trip/places'
import type { MoveKind, useMove } from '@/trip/useMove'

/** The days that are to come before a moving day. They are named, as in the landing of a stop. */
export type DayLanding = readonly OperationId[]

export function otherDays(trip: Trip, moving: OperationId): readonly Day[] {
  return trip.days.filter(({ id }) => !isSameId(id, moving))
}

function indexOf(trip: Trip, day: OperationId): number | null {
  const index = trip.days.findIndex(({ id }) => isSameId(id, day))
  return index < 0 ? null : index
}

/** Moves of a day among the others. Its spot is how many of them come before it. */
export const dayMoves: MoveKind<Day, number, DayLanding> = {
  nameOf: (trip, { id }) => `Day ${(indexOf(trip, id) ?? 0) + 1}`,
  spotOf: indexOf,
  isSameSpot: (a, b) => a === b,
  step: (trip, _, from, direction) => {
    if (direction === 'left') return Math.max(from - 1, 0)
    if (direction === 'right') return Math.min(from + 1, trip.days.length - 1)
    return from
  },
  landingAt: (trip, day, spot) =>
    otherDays(trip, day)
      .slice(0, spot)
      .map(({ id }) => id),
  resolveLanding: (trip, day, before) => indexBelow(otherDays(trip, day), before),
  describeSpot: (trip, _, spot) => `position ${spot + 1} of ${trip.days.length}`,
  preposition: () => 'at',
  describeLoss: () => 'The day was deleted, so it was not moved.',
}

export type DayMove = ReturnType<typeof useMove<Day, number, DayLanding>>
