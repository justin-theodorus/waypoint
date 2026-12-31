import type { OperationId, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { useCallback, useId, useRef, useState } from 'react'
import { MAX_STOPS } from '@/limits'
import { DayColumn } from '@/trip/DayColumn'
import { DeletedStop } from '@/trip/DeletedStop'
import { allStops, findStop, isSameId, isSameSpot, otherStops } from '@/trip/places'
import { StopCard, type StopPart } from '@/trip/StopCard'
import { stopChanges } from '@/trip/stopChanges'
import { StopDragArea } from '@/trip/StopDragArea'
import { StopEditor } from '@/trip/StopEditor'
import { StopLimit } from '@/trip/StopLimit'
import type { TripSync } from '@/trip/TripSync'
import { useStopMove } from '@/trip/useStopMove'

interface FocusRequest {
  readonly stop: OperationId
  readonly part: StopPart
}

interface Props {
  trip: Trip
  sync: TripSync
}

/** The days of a trip and everything that changes their stops. */
export function Board({ trip, sync }: Props) {
  const changes = stopChanges(sync)
  const moveHelpId = useId()
  const undoButton = useRef<HTMLButtonElement>(null)
  const isUndoNext = useRef(false)
  const [opened, setOpened] = useState<Stop | null>(null)
  const [deleted, setDeleted] = useState<Stop | null>(null)
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)
  const clearFocusRequest = useCallback(() => setFocusRequest(null), [])
  const stopMove = useStopMove(trip, (stop, day, after, by) => {
    changes.move(stop, day, after)
    if (by === 'keyboard') setFocusRequest({ stop, part: 'handle' })
  })
  const { move, spot, current } = stopMove

  // The editor keeps showing the last version of a stop that someone deletes.
  const openedNow = opened && findStop(trip, opened.id)
  if (openedNow && openedNow !== opened) setOpened(openedNow)
  const isUndoOffered = deleted !== null && !findStop(trip, deleted.id)

  const stopCount = allStops(trip).length
  const canAddStop = stopCount < MAX_STOPS
  const isLanding = move && spot && current && !isSameSpot(spot, current)
  return (
    <>
      <StopLimit count={stopCount} />
      <p id={moveHelpId} hidden>
        Press Space to pick up the stop, the arrow keys to move it, Space again to drop it, or
        Escape to put it back.
      </p>
      <StopDragArea trip={trip} stopMove={stopMove}>
        {trip.days.map((day, dayIndex) => (
          <DayColumn
            key={idKey(day.id)}
            day={day}
            number={dayIndex + 1}
            canAddStop={canAddStop}
            landingBefore={
              isLanding && spot.dayIndex === dayIndex
                ? (otherStops(day, move.stop.id)[spot.index] ?? null)
                : undefined
            }
            isLandingFollowed={move?.by === 'keyboard'}
            onAddStop={(name) => changes.add(day.id, day.stops.at(-1)?.id ?? null, name)}
          >
            {(stop) => {
              const isMoving = move !== null && isSameId(move.stop.id, stop.id)
              const isWanted = focusRequest !== null && isSameId(focusRequest.stop, stop.id)
              return (
                <StopCard
                  stop={stop}
                  isMoving={isMoving}
                  isLifted={isMoving && move.by === 'keyboard'}
                  moveHelpId={moveHelpId}
                  focusRequest={isWanted ? focusRequest.part : null}
                  onFocused={clearFocusRequest}
                  onOpen={() => setOpened(stop)}
                  onLift={() => stopMove.lift(stop, 'keyboard')}
                  onDrop={() => stopMove.drop()}
                />
              )
            }}
          </DayColumn>
        ))}
      </StopDragArea>
      <output aria-label="Moves" aria-live="assertive" className="sr-only">
        {stopMove.announcement}
      </output>
      <output className="pointer-events-none fixed inset-x-4 bottom-4 flex justify-center">
        {isUndoOffered && (
          <DeletedStop
            stop={deleted}
            canRestore={canAddStop}
            undoButton={undoButton}
            onUndo={() => {
              changes.restore(deleted.id)
              setFocusRequest({ stop: deleted.id, part: 'name' })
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
          canRestore={canAddStop}
          onSave={(fields) => {
            setOpened(null)
            changes.setFields(opened.id, fields)
          }}
          onDelete={() => {
            isUndoNext.current = true
            setOpened(null)
            setDeleted(opened)
            changes.delete(opened.id)
          }}
          onRestore={() => changes.restore(opened.id)}
          onClose={() => setOpened(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (isUndoNext.current) undoButton.current?.focus()
            else setFocusRequest({ stop: opened.id, part: 'name' })
            isUndoNext.current = false
          }}
        />
      )}
    </>
  )
}
