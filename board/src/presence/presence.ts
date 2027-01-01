import { idKey, type OperationId } from '@waypoint/core'

/** A day or a stop. */
export interface Target {
  readonly type: 'day' | 'stop'
  readonly id: OperationId
}

/** A point on a day or a stop, as parts of its width and height, so that it fits any screen. */
export interface Pointer {
  readonly x: number
  readonly y: number
}

export interface Presence {
  readonly place: Target | null
  /** What they are moving, which can be above another place. */
  readonly dragging: Target | null
  readonly pointer: Pointer | null
}

/** Where someone is, as told by one of their connections. */
export interface Person extends Presence {
  readonly connectionId: string
  readonly userId: string
  /** When they last moved, by the clock of their server. */
  readonly movedAtMs: number
}

export const NOWHERE: Presence = { place: null, dragging: null, pointer: null }

export const targetKey = ({ type, id }: Target) => `${type} ${idKey(id)}`

const isSameTarget = (a: Target | null, b: Target | null) =>
  a === b || (a !== null && b !== null && targetKey(a) === targetKey(b))

export const isSamePresence = (a: Presence, b: Presence) =>
  isSameTarget(a.place, b.place) &&
  isSameTarget(a.dragging, b.dragging) &&
  a.pointer?.x === b.pointer?.x &&
  a.pointer?.y === b.pointer?.y
