import type { Stop, Trip } from '@waypoint/core'

export interface PlacedStop {
  readonly stop: Stop
  /** The day it is on, or Ideas. */
  readonly place: string
}

/** The stops on the days and in Ideas, in order. */
export const placedStops = (trip: Trip): readonly PlacedStop[] => [
  ...trip.days.flatMap(({ stops }, index) =>
    stops.map((stop) => ({ stop, place: `Day ${index + 1}` })),
  ),
  ...trip.ideas.map((stop) => ({ stop, place: 'Ideas' })),
]
