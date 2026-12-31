import {
  AutoScroller,
  Cursor,
  Feedback,
  PointerActivationConstraints,
  PreventSelection,
} from '@dnd-kit/dom'
import { DragDropProvider, DragOverlay, PointerSensor } from '@dnd-kit/react'
import type { OperationId, Stop, StopField, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { X } from 'lucide-react'
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { MAX_STOPS } from '@/limits'
import { DayColumn } from '@/trip/DayColumn'
import { countStops, findStop, isSameId, isSameSpot, otherStops, type Spot } from '@/trip/places'
import { DraggedStop, StopCard } from '@/trip/StopCard'
import { type StopChanges, StopEditor } from '@/trip/StopEditor'
import { stopName } from '@/trip/stopName'
import type { TripSync } from '@/trip/TripSync'
import { useStopMove } from '@/trip/useStopMove'

const STOPS_LEFT_WARNING = 50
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
  sync: TripSync
}

/** The days of a trip and everything that changes their stops. */
export function Board({ trip, sync }: Props) {
  const moveHelpId = useId()
  const days = useRef<HTMLDivElement>(null)
  const pointer = useRef<Point | null>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const [opened, setOpened] = useState<Stop | null>(null)
  const [deleted, setDeleted] = useState<Stop | null>(null)
  const [focusRequest, setFocusRequest] = useState<OperationId | null>(null)
  const clearFocusRequest = useCallback(() => setFocusRequest(null), [])
  const { move, spot, current, announcement, lift, aim, drop, cancel } = useStopMove(trip, moveStop)

  // The editor keeps showing the last version of a stop that someone deletes.
  const openedNow = opened && findStop(trip, opened.id)
  if (openedNow && openedNow !== opened) setOpened(openedNow)
  const isUndoOffered = deleted !== null && !findStop(trip, deleted.id)

  function addStop(day: OperationId, after: OperationId | null, name: string) {
    sync.change((replica, nowMs) => {
      const stop = replica.addStop({ day, after, nowMs })
      replica.setStopField(stop.id, 'name', name, { nowMs })
    })
  }

  function moveStop(stop: OperationId, day: OperationId, after: OperationId | null) {
    sync.change((replica, nowMs) => replica.moveStop(stop, { day, after, nowMs }))
    if (move?.by === 'keyboard') setFocusRequest(stop)
  }

  function saveStop(stop: OperationId, { name, time, notes, link }: StopChanges) {
    setOpened(null)
    sync.change((replica, nowMs) => {
      for (const [field, value] of Object.entries({ name, time, notes, link })) {
        if (value !== undefined) replica.setStopField(stop, field as StopField, value, { nowMs })
      }
    })
  }

  function deleteStop(stop: Stop) {
    setOpened(null)
    setDeleted(stop)
    sync.change((replica, nowMs) => replica.deleteStop(stop.id, { nowMs }))
  }

  function restoreStop(stop: OperationId) {
    sync.change((replica, nowMs) => replica.restoreStop(stop, { nowMs }))
  }

  const spotUnder = (point: Point) => days.current && move && spotAt(days.current, move.stop, point)

  // During a drag the days can also scroll under a pointer that does not move.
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

  const stopCount = countStops(trip)
  const isLanding = move && spot && current && !isSameSpot(spot, current)
  return (
    <DragDropProvider
      sensors={SENSORS}
      plugins={PLUGINS}
      onDragStart={({ operation }) => {
        const stop = trip.days
          .flatMap(({ stops }) => stops)
          .find(({ id }) => idKey(id) === operation.source?.id)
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
      <StopLimit count={stopCount} />
      <p id={moveHelpId} hidden>
        Press Space to pick up the stop, the arrow keys to move it, Space again to drop it, or
        Escape to put it back.
      </p>
      <div
        ref={days}
        className="-mx-4 flex items-start gap-4 overflow-x-auto scroll-px-4 px-4 pt-px pb-20"
      >
        {trip.days.map((day, dayIndex) => (
          <DayColumn
            key={idKey(day.id)}
            day={day}
            number={dayIndex + 1}
            canAddStop={stopCount < MAX_STOPS}
            landingBefore={
              isLanding && spot.dayIndex === dayIndex
                ? (otherStops(day, move.stop.id)[spot.index] ?? null)
                : undefined
            }
            isLandingFollowed={move?.by === 'keyboard'}
            onAddStop={(name) => addStop(day.id, day.stops.at(-1)?.id ?? null, name)}
          >
            {(stop) => (
              <StopCard
                stop={stop}
                isMoving={move !== null && isSameId(move.stop.id, stop.id)}
                moveHelpId={moveHelpId}
                hasFocusRequest={focusRequest !== null && isSameId(focusRequest, stop.id)}
                onFocused={clearFocusRequest}
                onOpen={() => setOpened(stop)}
                onLift={() => lift(stop, 'keyboard')}
              />
            )}
          </DayColumn>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {move?.by === 'pointer' && <DraggedStop stop={move.stop} />}
      </DragOverlay>
      <output aria-label="Moves" aria-live="assertive" className="sr-only">
        {announcement}
      </output>
      <output className="pointer-events-none fixed inset-x-4 bottom-4 flex justify-center">
        {isUndoOffered && (
          <DeletedStop
            stop={deleted}
            undoButton={undoButton}
            onUndo={() => {
              restoreStop(deleted.id)
              setFocusRequest(deleted.id)
              setDeleted(null)
            }}
            onDismiss={() => setDeleted(null)}
          />
        )}
      </output>
      {opened && (
        <StopEditor
          key={idKey(opened.id)}
          stop={opened}
          isDeleted={!openedNow}
          onSave={(changes) => saveStop(opened.id, changes)}
          onDelete={() => deleteStop(opened)}
          onRestore={() => restoreStop(opened.id)}
          onClose={() => setOpened(null)}
          onCloseAutoFocus={(event) => {
            if (!undoButton.current) return
            event.preventDefault()
            undoButton.current.focus()
          }}
        />
      )}
    </DragDropProvider>
  )
}

interface DeletedStopProps {
  stop: Stop
  undoButton: RefObject<HTMLButtonElement | null>
  onUndo: () => void
  onDismiss: () => void
}

function DeletedStop({ stop, undoButton, onUndo, onDismiss }: DeletedStopProps) {
  return (
    <span className="pointer-events-auto flex max-w-full items-center gap-2 rounded-lg border bg-popover p-2 pl-3 text-sm text-popover-foreground shadow-lg">
      <span className="truncate">Deleted {stopName(stop)}</span>
      <Button ref={undoButton} size="sm" variant="outline" onClick={onUndo}>
        Undo
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}>
        <X />
      </Button>
    </span>
  )
}

function StopLimit({ count }: { count: number }) {
  if (count < MAX_STOPS - STOPS_LEFT_WARNING) return null
  return (
    <Alert>
      <AlertTitle>
        {count < MAX_STOPS
          ? `This trip has ${count} of ${MAX_STOPS} stops.`
          : `This trip has ${count} stops, and that is the limit. Delete a stop to add another.`}
      </AlertTitle>
    </Alert>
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
