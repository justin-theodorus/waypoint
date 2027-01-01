import type { Stop } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { Fragment, type ReactNode } from 'react'
import { LandingLine } from '@/trip/LandingLine'

interface Props {
  stops: readonly Stop[]
  /** Where a moving stop would land: before this stop, or after all of them if null. */
  landingBefore?: Stop | null | undefined
  /** Whether to scroll to where it would land. A pointer is there already. */
  isLandingFollowed?: boolean
  children: (stop: Stop) => ReactNode
}

/** The stops on a day or in Ideas, and where a moving one would land among them. */
export function StopList({ stops, landingBefore, isLandingFollowed = false, children }: Props) {
  const landing = <LandingLine of="stop" isFollowed={isLandingFollowed} />
  return (
    <ul className="flex flex-col gap-2 empty:hidden">
      {stops.map((stop) => (
        <Fragment key={idKey(stop.id)}>
          {landingBefore === stop && landing}
          {children(stop)}
        </Fragment>
      ))}
      {landingBefore === null && landing}
    </ul>
  )
}
