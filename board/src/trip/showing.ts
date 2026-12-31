import type { OperationId } from '@waypoint/core'

export type StopPart = 'handle' | 'name'

/** A stop or a day to scroll to, and what of it to focus, if anything. */
export interface ShowRequest {
  readonly id: OperationId
  readonly focus: StopPart | null
}

export interface ShowProps {
  /** Set when this is what to show now. */
  showRequest: ShowRequest | null
  onShown: () => void
}

/** Scroll no further than needed, in both directions. */
export const NEAREST: ScrollIntoViewOptions = { block: 'nearest', inline: 'nearest' }
