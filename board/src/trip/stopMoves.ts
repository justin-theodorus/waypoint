import type { Stop } from '@waypoint/core'
import {
  describeSpot,
  isSameSpot,
  type Landing,
  landingAt,
  resolveLanding,
  type Spot,
  spotOf,
  step,
} from '@/trip/places'
import { stopName } from '@/trip/stopName'
import type { MoveKind, useMove } from '@/trip/useMove'

/** Moves of a stop within its day and to other days. */
export const stopMoves: MoveKind<Stop, Spot, Landing> = {
  nameOf: (_, stop) => stopName(stop),
  spotOf,
  isSameSpot,
  step,
  landingAt,
  resolveLanding,
  describeSpot,
  preposition: 'on',
  describeLoss: (stop) => `${stopName(stop)} is no longer on a day, so it was not moved.`,
}

export type StopMove = ReturnType<typeof useMove<Stop, Spot, Landing>>
