import {
  AutoScroller,
  Cursor,
  Feedback,
  PointerActivationConstraints,
  PreventSelection,
} from '@dnd-kit/dom'
import { DragDropProvider, DragOverlay, PointerSensor } from '@dnd-kit/react'
import type { Day, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { type ReactNode, useEffect, useRef } from 'react'
import { DraggedDay } from '@/trip/DayColumn'
import { DayRow } from '@/trip/DayRow'
import type { DayMove } from '@/trip/dayMoves'
import { allStops, isSameId, type Spot } from '@/trip/places'
import { DraggedStop } from '@/trip/StopCard'
import type { StopMove } from '@/trip/stopMoves'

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
  dayMove: DayMove
  /** Ideas and the days, side by side. */
  children: ReactNode
}

/** Lets days and stops be dragged with a mouse or a finger. */
export function DragArea({ trip, stopMove, dayMove, children }: Props) {
  const columns = useRef<HTMLDivElement>(null)
  const pointer = useRef<Point | null>(null)
  const isDragging = (stopMove.move ?? dayMove.move)?.by === 'pointer'

  function stopSpotUnder(point: Point): Spot | null {
    const { move } = stopMove
    return move && columns.current && stopSpotAt(columns.current, move.moved, point)
  }

  function daySpotUnder(point: Point): number | null {
    const { move } = dayMove
    return move && columns.current && daySpotAt(columns.current, move.moved, point)
  }

  function follow() {
    if (!pointer.current) return
    const stopSpot = stopSpotUnder(pointer.current)
    if (stopSpot) stopMove.aim(stopSpot)
    const daySpot = daySpotUnder(pointer.current)
    if (daySpot !== null) dayMove.aim(daySpot)
  }

  // The columns can also scroll under a pointer that does not move.
  useEffect(() => {
    if (!isDragging) return
    const listeners = new AbortController()
    window.addEventListener('scroll', follow, { capture: true, signal: listeners.signal })
    return () => listeners.abort()
  })

  return (
    <DragDropProvider
      sensors={SENSORS}
      plugins={PLUGINS}
      onDragStart={({ operation }) => {
        const isDragged = ({ id }: Stop | Day) => idKey(id) === operation.source?.id
        const stop = allStops(trip).find(isDragged)
        const day = trip.days.find(isDragged)
        if (stop) stopMove.lift(stop, 'pointer')
        else if (day) dayMove.lift(day, 'pointer')
      }}
      onDragMove={({ to }) => {
        if (!to) return
        pointer.current = to
        follow()
      }}
      onDragEnd={({ canceled, nativeEvent }) => {
        if (canceled) {
          stopMove.cancel()
          dayMove.cancel()
          return
        }
        const point = nativeEvent instanceof PointerEvent && {
          x: nativeEvent.clientX,
          y: nativeEvent.clientY,
        }
        stopMove.drop((point && stopSpotUnder(point)) || undefined)
        dayMove.drop((point ? daySpotUnder(point) : null) ?? undefined)
      }}
    >
      <DayRow ref={columns}>{children}</DayRow>
      <DragOverlay dropAnimation={null}>
        <Dragged trip={trip} stopMove={stopMove} dayMove={dayMove} />
      </DragOverlay>
    </DragDropProvider>
  )
}

function Dragged({ trip, stopMove, dayMove }: Omit<Props, 'children'>) {
  if (stopMove.move?.by === 'pointer') return <DraggedStop stop={stopMove.move.moved} />
  if (dayMove.move?.by !== 'pointer') return null
  const { id } = dayMove.move.moved
  const index = trip.days.findIndex((day) => isSameId(day.id, id))
  const day = trip.days[index]
  return day && <DraggedDay day={day} number={index + 1} />
}

/** The spot on the day nearest to a point on the screen, or in Ideas, below the stops above it. */
function stopSpotAt(columns: HTMLElement, moving: Stop, { x, y }: Point): Spot | null {
  const days = [...columns.querySelectorAll('[data-day]')]
  const sections = [...columns.querySelectorAll('[data-ideas]'), ...days]
  const distances = sections.map((section) => {
    const { left, right } = section.getBoundingClientRect()
    return Math.max(left - x, x - right, 0)
  })
  const nearest = sections[distances.indexOf(Math.min(...distances))]
  if (!nearest) return null
  const cards = nearest.querySelectorAll<HTMLElement>('[data-stop]')
  const above = [...cards].filter((card) => {
    const { top, height } = card.getBoundingClientRect()
    return card.dataset.stop !== idKey(moving.id) && top + height / 2 < y
  })
  const dayIndex = days.indexOf(nearest)
  return { dayIndex: dayIndex < 0 ? null : dayIndex, index: above.length }
}

/** How many of the other days are to the left of a point on the screen. */
function daySpotAt(columns: HTMLElement, moving: Day, { x }: Point): number {
  const sections = [...columns.querySelectorAll<HTMLElement>('[data-day]')]
  const before = sections.filter((section) => {
    const { left, width } = section.getBoundingClientRect()
    return section.dataset.day !== idKey(moving.id) && left + width / 2 < x
  })
  return before.length
}
