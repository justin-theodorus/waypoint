import type { OperationId, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'

/** Where a stop is or would be: the day or Ideas, and how many other stops there come before. */
export interface Spot {
  /** Null for Ideas. */
  readonly dayIndex: number | null
  readonly index: number
}

/**
 * Where a moving stop is to land: on this day or in Ideas, below these stops.
 *
 * It names stops instead of counting them, because others may change the trip before it lands.
 */
export interface Landing {
  /** Null for Ideas. */
  readonly day: OperationId | null
  readonly above: readonly OperationId[]
}

export type Direction = 'up' | 'down' | 'left' | 'right'

export const isSameId = (a: OperationId, b: OperationId) => idKey(a) === idKey(b)

export const isSameSpot = (a: Spot, b: Spot) => a.dayIndex === b.dayIndex && a.index === b.index

/** The stops on the days and in Ideas. */
export const allStops = (trip: Trip): readonly Stop[] => [
  ...trip.days.flatMap(({ stops }) => stops),
  ...trip.ideas,
]

export function findStop(trip: Trip, id: OperationId): Stop | undefined {
  return allStops(trip).find((stop) => isSameId(stop.id, id))
}

/** The stops on a day, or in Ideas if that is null, without the moving one. */
export function otherStops(
  trip: Trip,
  dayIndex: number | null,
  moving: OperationId,
): readonly Stop[] {
  const stops = dayIndex === null ? trip.ideas : trip.days[dayIndex]?.stops
  return stops?.filter(({ id }) => !isSameId(id, moving)) ?? []
}

/** Where a stop is now, or null if it is not on the trip. */
export function spotOf(trip: Trip, stop: OperationId): Spot | null {
  const indexIn = (stops: readonly Stop[]) => stops.findIndex(({ id }) => isSameId(id, stop))
  const inIdeas = indexIn(trip.ideas)
  if (inIdeas >= 0) return { dayIndex: null, index: inIdeas }
  for (const [dayIndex, { stops }] of trip.days.entries()) {
    const index = indexIn(stops)
    if (index >= 0) return { dayIndex, index }
  }
  return null
}

export function landingAt(
  trip: Trip,
  stop: OperationId,
  { dayIndex, index }: Spot,
): Landing | null {
  const day = dayIndex === null ? null : trip.days[dayIndex]?.id
  if (day === undefined) return null
  const above = otherStops(trip, dayIndex, stop).slice(0, index)
  return { day, above: above.map(({ id }) => id) }
}

/** The index below the last of the named stops or days that is still there. */
export function indexBelow(
  others: readonly { readonly id: OperationId }[],
  above: readonly OperationId[],
): number {
  const lowest = above.findLast((id) => others.some((other) => isSameId(other.id, id)))
  return lowest ? others.findIndex(({ id }) => isSameId(id, lowest)) + 1 : 0
}

/** The spot below the last of the named stops that is still there, or null without the day. */
export function resolveLanding(trip: Trip, stop: OperationId, landing: Landing): Spot | null {
  const { day, above } = landing
  const dayIndex = day && trip.days.findIndex(({ id }) => isSameId(id, day))
  if (dayIndex === -1) return null
  return { dayIndex, index: indexBelow(otherStops(trip, dayIndex, stop), above) }
}

/** One step away, or the same spot at the edge of the trip. Ideas are to the left of the days. */
export function step(trip: Trip, stop: OperationId, from: Spot, direction: Direction): Spot {
  const count = (dayIndex: number | null) => otherStops(trip, dayIndex, stop).length
  switch (direction) {
    case 'up':
      return { ...from, index: Math.max(from.index - 1, 0) }
    case 'down':
      return { ...from, index: Math.min(from.index + 1, count(from.dayIndex)) }
    case 'left':
    case 'right': {
      const column = (from.dayIndex ?? -1) + (direction === 'left' ? -1 : 1)
      if (column < -1 || column >= trip.days.length) return from
      const dayIndex = column === -1 ? null : column
      return { dayIndex, index: Math.min(from.index, count(dayIndex)) }
    }
  }
}

export function describeSpot(trip: Trip, stop: OperationId, spot: Spot): string {
  const { dayIndex, index } = spot
  const count = otherStops(trip, dayIndex, stop).length + 1
  const column = dayIndex === null ? 'Ideas' : `day ${dayIndex + 1}`
  return `${column}, position ${index + 1} of ${count}`
}
