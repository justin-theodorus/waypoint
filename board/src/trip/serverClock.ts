import type { ServerClock } from '@waypoint/core'

/** When the hello was sent and a message arrived, by the clock here. */
export interface AnswerTimes {
  readonly askedMs: number
  readonly answeredMs: number
}

/**
 * Compare the server's time with the clock here, at which it was asked and answered.
 *
 * The time in between does not count as a wrong clock, because the answer can take long.
 */
export function readServerClock(
  serverMs: number,
  { askedMs, answeredMs }: AnswerTimes,
): ServerClock {
  const isRight = askedMs <= serverMs && serverMs <= answeredMs
  return { serverMs, leadMs: isRight ? 0 : answeredMs - serverMs }
}
