import type { Stop } from '@waypoint/core'

/** What to call a stop. It has no name until the operation that sets one has arrived. */
export const stopName = ({ name }: Stop) => name ?? 'Unnamed stop'
