import type { Stop, Trip } from '@waypoint/core'

export interface ListedStop {
  readonly stop: Stop
  /** The day it is on, or Ideas. */
  readonly where: string
}

/** The stops on the days and in Ideas, in order. */
export const listedStops = (trip: Trip): readonly ListedStop[] => [
  ...trip.days.flatMap(({ stops }, index) =>
    stops.map((stop) => ({ stop, where: `Day ${index + 1}` })),
  ),
  ...trip.ideas.map((stop) => ({ stop, where: 'Ideas' })),
]
