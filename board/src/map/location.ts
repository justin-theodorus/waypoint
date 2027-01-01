import type { Location, Stop } from '@waypoint/core'
import type { LngLat } from 'maplibre-gl'

export const DEGREE_E6 = 1_000_000

export interface LocatedStop extends Stop {
  readonly location: Location
}

export const isLocated = (stop: Stop): stop is LocatedStop => stop.location !== null

/** A point on the map as operations have it, in whole millionths of a degree. */
export function toLocation(point: LngLat): Location {
  const { lat, lng } = point.wrap()
  return { latitudeE6: toE6(lat), longitudeE6: toE6(lng) }
}

// Rounding can give -0, and adding 0 makes that 0.
const toE6 = (degrees: number) => Math.round(degrees * DEGREE_E6) + 0

export const toLngLat = ({ latitudeE6, longitudeE6 }: Location): [number, number] => [
  longitudeE6 / DEGREE_E6,
  latitudeE6 / DEGREE_E6,
]
