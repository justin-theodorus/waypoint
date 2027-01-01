import type { OperationId, Trip } from '@waypoint/core'
import { useEffect, useState } from 'react'
import type { Direction } from '@/trip/places'

export type Means = 'pointer' | 'keyboard'

/** Something on the trip that can be moved. */
interface Movable {
  readonly id: OperationId
}

/** What moving a stop and moving a day do not have in common. */
export interface MoveKind<Moved extends Movable, Spot, Landing> {
  nameOf(trip: Trip, moved: Moved): string
  /** Where it is now, or null if it is not on the trip. */
  spotOf(trip: Trip, id: OperationId): Spot | null
  isSameSpot(a: Spot, b: Spot): boolean
  /** One step away, or the same spot if there is nothing further that way. */
  step(trip: Trip, id: OperationId, from: Spot, direction: Direction): Spot
  /** A spot in terms that hold when others change the trip. */
  landingAt(trip: Trip, id: OperationId, spot: Spot): Landing | null
  resolveLanding(trip: Trip, id: OperationId, landing: Landing): Spot | null
  describeSpot(trip: Trip, id: OperationId, spot: Spot): string
  /** What goes before the description of a spot. */
  preposition(spot: Spot): string
  /** Says that it is no longer on the trip. */
  describeLoss(moved: Moved): string
}

interface Move<Moved, Landing> {
  readonly moved: Moved
  readonly by: Means
  /** Null until it is moved, so that a drop without a move changes nothing. */
  readonly landing: Landing | null
}

interface Options<Landing> {
  trip: Trip
  /** Called when it is dropped somewhere else. */
  onMove: (id: OperationId, landing: Landing, by: Means) => void
  /** Called with what a screen reader is to say. */
  announce: (text: string) => void
}

const DIRECTIONS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
}

/**
 * One stop or day on its way to another place, by pointer or keyboard.
 *
 * The trip changes only when it is dropped, so that others can keep changing it meanwhile.
 */
export function useMove<Moved extends Movable, Spot, Landing>(
  kind: MoveKind<Moved, Spot, Landing>,
  { trip, onMove, announce }: Options<Landing>,
) {
  const [move, setMove] = useState<Move<Moved, Landing> | null>(null)

  const current = move && kind.spotOf(trip, move.moved.id)
  if (move && current === null) {
    setMove(null)
    announce(kind.describeLoss(move.moved))
  }
  // When someone deletes the day a stop was to land on, it stays where it is.
  const spot =
    (move?.landing && kind.resolveLanding(trip, move.moved.id, move.landing)) ?? current ?? null

  function describe(id: OperationId, at: Spot): string {
    return kind.describeSpot(trip, id, at)
  }

  function lift(moved: Moved, by: Means) {
    const from = kind.spotOf(trip, moved.id)
    if (from === null) return
    setMove({ moved, by, landing: null })
    announce(`Picked up ${kind.nameOf(trip, moved)}. ${capitalize(describe(moved.id, from))}.`)
  }

  function aim(to: Spot) {
    if (!move || spot === null || kind.isSameSpot(to, spot)) return
    const landing = kind.landingAt(trip, move.moved.id, to)
    if (!landing) return
    setMove({ ...move, landing })
    announce(`${capitalize(describe(move.moved.id, to))}.`)
  }

  function drop(to: Spot | null = spot) {
    if (!move || current === null || to === null) return
    const { moved, by } = move
    const landing = kind.landingAt(trip, moved.id, to)
    if (!landing) return
    setMove(null)
    announce(
      `Dropped ${kind.nameOf(trip, moved)} ${kind.preposition(to)} ${describe(moved.id, to)}.`,
    )
    if (!kind.isSameSpot(to, current)) onMove(moved.id, landing, by)
  }

  function cancel() {
    if (!move || current === null) return
    const { moved } = move
    setMove(null)
    announce(
      `${kind.nameOf(trip, moved)} is back ${kind.preposition(current)} ${describe(moved.id, current)}.`,
    )
  }

  function onKeyDown(event: KeyboardEvent) {
    const direction = DIRECTIONS[event.key]
    if (event.key === 'Tab') return cancel()
    if (direction && move && spot !== null) aim(kind.step(trip, move.moved.id, spot, direction))
    else if (event.key === 'Escape') cancel()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  function onPointerDown({ target }: PointerEvent) {
    // A press on the handle drops it.
    if (target instanceof Element && target.closest('[data-lifted]')) return
    cancel()
  }

  useEffect(() => {
    if (move?.by !== 'keyboard') return
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    window.addEventListener('keydown', onKeyDown, options)
    window.addEventListener('pointerdown', onPointerDown, options)
    return () => listeners.abort()
  })

  return {
    move,
    /** Where it would land, if that is not where it is. */
    target: spot !== null && current !== null && !kind.isSameSpot(spot, current) ? spot : null,
    lift,
    aim,
    drop,
    cancel,
  }
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
