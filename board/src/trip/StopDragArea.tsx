import {
  AutoScroller,
  Cursor,
  Feedback,
  PointerActivationConstraints,
  PreventSelection,
} from '@dnd-kit/dom'
import { DragDropProvider, DragOverlay, PointerSensor } from '@dnd-kit/react'
import type { Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { type ReactNode, useEffect, useRef } from 'react'
import { allStops, type Spot } from '@/trip/places'
import { DraggedStop } from '@/trip/StopCard'
import type { StopMove } from '@/trip/useStopMove'

const DRAG_DISTANCE_PX = 5
// Not the library's keyboard sensor and announcements, which know nothing about days.
const SENSORS = [
  PointerSensor.configure({
    activationConstraints: [new PointerActivationConstraints.Distance({ value: DRAG_DISTANCE_PX })],
  }),
]
const PLUGINS = [AutoScroller, Cursor, Feedback, PreventSelection]

interface Point {
  readonly x: number
  readonly y: number
}

interface Props {
  trip: Trip
  stopMove: StopMove
  /** The days, side by side. */
  children: ReactNode
}

/** Lets the stops on the days inside it be dragged with a mouse or a finger. */
export function StopDragArea({ trip, stopMove, children }: Props) {
  const { move, lift, aim, drop, cancel } = stopMove
  const days = useRef<HTMLDivElement>(null)
  const pointer = useRef<Point | null>(null)

  const spotUnder = (point: Point) => days.current && move && spotAt(days.current, move.stop, point)

  // The days can also scroll under a pointer that does not move.
  useEffect(() => {
    if (move?.by !== 'pointer') return
    const listeners = new AbortController()
    const follow = () => {
      const under = pointer.current && spotUnder(pointer.current)
      if (under) aim(under)
    }
    window.addEventListener('scroll', follow, { capture: true, signal: listeners.signal })
    return () => listeners.abort()
  })

  return (
    <DragDropProvider
      sensors={SENSORS}
      plugins={PLUGINS}
      onDragStart={({ operation }) => {
        const stop = allStops(trip).find(({ id }) => idKey(id) === operation.source?.id)
        if (stop) lift(stop, 'pointer')
      }}
      onDragMove={({ to }) => {
        if (!to) return
        pointer.current = to
        const under = spotUnder(to)
        if (under) aim(under)
      }}
      onDragEnd={({ canceled, nativeEvent }) => {
        if (canceled) return cancel()
        const under =
          nativeEvent instanceof PointerEvent &&
          spotUnder({ x: nativeEvent.clientX, y: nativeEvent.clientY })
        drop(under || undefined)
      }}
    >
      <div
        ref={days}
        className="-mx-4 flex items-start gap-4 overflow-x-auto scroll-px-4 px-4 pt-px pb-20"
      >
        {children}
      </div>
      <DragOverlay dropAnimation={null}>
        {move?.by === 'pointer' && <DraggedStop stop={move.stop} />}
      </DragOverlay>
    </DragDropProvider>
  )
}

/** The spot on the day nearest to a point on the screen, below the stops above the point. */
function spotAt(days: HTMLElement, moving: Stop, { x, y }: Point): Spot | null {
  const sections = [...days.querySelectorAll('[data-day]')]
  const distances = sections.map((section) => {
    const { left, right } = section.getBoundingClientRect()
    return Math.max(left - x, x - right, 0)
  })
  const dayIndex = distances.indexOf(Math.min(...distances))
  const cards = sections[dayIndex]?.querySelectorAll<HTMLElement>('[data-stop]')
  if (!cards) return null
  const above = [...cards].filter((card) => {
    const { top, height } = card.getBoundingClientRect()
    return card.dataset.stop !== idKey(moving.id) && top + height / 2 < y
  })
  return { dayIndex, index: above.length }
}
