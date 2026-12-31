import type { OperationId, Stop, Trip } from '@waypoint/core'
import { useEffect, useState } from 'react'
import {
  describeSpot,
  type Direction,
  isSameSpot,
  type Landing,
  landingAt,
  otherStops,
  resolveLanding,
  type Spot,
  spotOf,
  step,
} from '@/trip/places'
import { stopName } from '@/trip/stopName'

type Means = 'pointer' | 'keyboard'

interface Move {
  readonly stop: Stop
  readonly by: Means
  /** Null until it is moved, so that a drop without a move changes nothing. */
  readonly landing: Landing | null
}

type MoveStop = (stop: OperationId, day: OperationId, after: OperationId | null, by: Means) => void

const DIRECTIONS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
}

/**
 * One stop on its way to another place, by pointer or keyboard.
 *
 * The trip changes only when the stop is dropped, so that others can keep changing it meanwhile.
 */
export function useStopMove(trip: Trip, onMove: MoveStop) {
  const [move, setMove] = useState<Move | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const current = move && spotOf(trip, move.stop.id)
  if (move && !current) {
    setMove(null)
    setAnnouncement(`${stopName(move.stop)} is no longer on a day, so it was not moved.`)
  }
  // When someone deletes the day it was to land on, it stays where it is.
  const landing = move?.landing && resolveLanding(trip, move.stop.id, move.landing)
  const spot = landing || current

  function lift(stop: Stop, by: Means) {
    const from = spotOf(trip, stop.id)
    if (!from) return
    setMove({ stop, by, landing: null })
    setAnnouncement(
      `Picked up ${stopName(stop)}. ${capitalize(describeSpot(trip, stop.id, from))}.`,
    )
  }

  function aim(to: Spot) {
    if (!move || !spot || isSameSpot(to, spot)) return
    const landing = landingAt(trip, move.stop.id, to)
    if (!landing) return
    setMove({ ...move, landing })
    setAnnouncement(`${capitalize(describeSpot(trip, move.stop.id, to))}.`)
  }

  function drop(to = spot) {
    const day = to && trip.days[to.dayIndex]
    if (!move || !current || !day) return
    const { id } = move.stop
    setMove(null)
    setAnnouncement(`Dropped ${stopName(move.stop)} on ${describeSpot(trip, id, to)}.`)
    if (isSameSpot(to, current)) return
    onMove(id, day.id, otherStops(day, id)[to.index - 1]?.id ?? null, move.by)
  }

  function cancel() {
    if (!move || !current) return
    setMove(null)
    setAnnouncement(
      `${stopName(move.stop)} is back on ${describeSpot(trip, move.stop.id, current)}.`,
    )
  }

  function onKeyDown(event: KeyboardEvent) {
    const direction = DIRECTIONS[event.key]
    if (event.key === 'Tab') return cancel()
    if (direction && move && spot) aim(step(trip, move.stop.id, spot, direction))
    else if (event.key === 'Escape') cancel()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  function onPointerDown({ target }: PointerEvent) {
    // A press on the handle drops the stop.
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

  return { move, spot, current, announcement, lift, aim, drop, cancel }
}

export type StopMove = ReturnType<typeof useStopMove>

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
