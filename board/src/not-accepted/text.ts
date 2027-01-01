import type { NotAccepted, NotAcceptedChange } from '@/offline/database'

export const tripNameOf = ({ tripName }: NotAccepted) => tripName ?? 'Unnamed trip'

export const countChanges = ({ length }: NotAccepted['changes']) =>
  length === 1 ? '1 change' : `${length} changes`

const NO_RIGHT =
  'This happens when you can no longer change a trip by the time your changes arrive, for example after working offline.'
const TRIP_FULL =
  'The trip was full when they arrived. A trip can have only so many changes, and nobody can make room, because its history keeps every one of them.'

export interface ChangesWithReason {
  readonly reason: string
  readonly changes: readonly NotAcceptedChange[]
}

/** The changes by why they were not accepted, without reasons that no change has. */
export function byReason({ changes }: NotAccepted): ChangesWithReason[] {
  return [
    { reason: NO_RIGHT, changes: changes.filter(({ isTripFull }) => !isTripFull) },
    { reason: TRIP_FULL, changes: changes.filter(({ isTripFull }) => isTripFull) },
  ].filter((group) => group.changes.length > 0)
}
