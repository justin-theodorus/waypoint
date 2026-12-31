import type { Day, OperationId, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'

/** Where a stop is or would be: the day, and how many of its other stops come before. */
export interface Spot {
  readonly dayIndex: number
  readonly index: number
}

/**
 * Where a moving stop is to land: on this day, below these stops.
 *
 * It names stops instead of counting them, because others may change the day before it lands.
 */
export interface Landing {
  readonly day: OperationId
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

export function otherStops(day: Day | undefined, moving: OperationId): readonly Stop[] {
  return day?.stops.filter(({ id }) => !isSameId(id, moving)) ?? []
}

/** Where a stop is now, or null if it is not on a day. */
export function spotOf(trip: Trip, stop: OperationId): Spot | null {
  for (const [dayIndex, { stops }] of trip.days.entries()) {
    const index = stops.findIndex(({ id }) => isSameId(id, stop))
    if (index >= 0) return { dayIndex, index }
  }
  return null
}

export function landingAt(trip: Trip, stop: OperationId, spot: Spot): Landing | null {
  const day = trip.days[spot.dayIndex]
  if (!day) return null
  const above = otherStops(day, stop).slice(0, spot.index)
  return { day: day.id, above: above.map(({ id }) => id) }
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
  const dayIndex = trip.days.findIndex(({ id }) => isSameId(id, landing.day))
  if (dayIndex < 0) return null
  return { dayIndex, index: indexBelow(otherStops(trip.days[dayIndex], stop), landing.above) }
}

/** One step away, or the same spot at the edge of the trip. */
export function step(trip: Trip, stop: OperationId, from: Spot, direction: Direction): Spot {
  const count = (dayIndex: number) => otherStops(trip.days[dayIndex], stop).length
  switch (direction) {
    case 'up':
      return { ...from, index: Math.max(from.index - 1, 0) }
    case 'down':
      return { ...from, index: Math.min(from.index + 1, count(from.dayIndex)) }
    case 'left':
    case 'right': {
      const dayIndex = from.dayIndex + (direction === 'left' ? -1 : 1)
      if (!trip.days[dayIndex]) return from
      return { dayIndex, index: Math.min(from.index, count(dayIndex)) }
    }
  }
}

export function describeSpot(trip: Trip, stop: OperationId, spot: Spot): string {
  const count = otherStops(trip.days[spot.dayIndex], stop).length + 1
  return `day ${spot.dayIndex + 1}, position ${spot.index + 1} of ${count}`
}
