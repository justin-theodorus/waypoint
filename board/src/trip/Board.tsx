import type { OperationId, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { useCallback, useId, useRef, useState } from 'react'
import { MAX_STOPS } from '@/limits'
import { AddStop } from '@/trip/AddStop'
import { DayColumn } from '@/trip/DayColumn'
import { DeletedStop } from '@/trip/DeletedStop'
import { allStops, findStop, isSameId, isSameSpot, type Landing, otherStops } from '@/trip/places'
import { StopCard, type StopPart } from '@/trip/StopCard'
import { type FieldChange, stopChanges } from '@/trip/stopChanges'
import { StopDragArea } from '@/trip/StopDragArea'
import { StopEditor } from '@/trip/StopEditor'
import { StopLimit } from '@/trip/StopLimit'
import type { TripSync } from '@/trip/TripSync'
import { type Means, useStopMove } from '@/trip/useStopMove'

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
  /** Focus a stop after a change, unless the user has gone elsewhere while it was saved. */
  function focusIfLost(request: FocusRequest) {
    const { activeElement } = document
    if (!activeElement || activeElement === document.body) setFocusRequest(request)
  }

  async function moveStop(stop: OperationId, landing: Landing, by: Means) {
    await changes.move(stop, landing)
    // Only now is there a card on another day to focus.
    if (by === 'keyboard') focusIfLost({ stop, part: 'handle' })
  }

  const stopMove = useStopMove(trip, (stop, landing, by) => void moveStop(stop, landing, by))
  const { move, spot, current } = stopMove

  // The editor keeps showing the last version of a stop that someone deletes.
  const openedNow = opened && findStop(trip, opened.id)
  if (openedNow && openedNow !== opened) setOpened(openedNow)
  const isUndoOffered = deleted !== null && !findStop(trip, deleted.id)

  const stopCount = allStops(trip).length
  const canAddStop = stopCount < MAX_STOPS
  const isLanding = move && spot && current && !isSameSpot(spot, current)

  /** Close the editor, unless it shows another stop by now. */
  function closeEditor(stop: OperationId) {
    setOpened((shown) => (shown && isSameId(shown.id, stop) ? null : shown))
  }

  async function saveStop(stop: OperationId, fields: readonly FieldChange[]) {
    const isSaved = await changes.setFields(stop, fields)
    if (isSaved) closeEditor(stop)
    return isSaved
  }

  async function deleteStop(stop: Stop) {
    const isSaved = await changes.delete(stop.id)
    if (isSaved) {
      isUndoNext.current = true
      closeEditor(stop.id)
      setDeleted(stop)
    }
    return isSaved
  }

  async function undoDelete(stop: Stop) {
    setDeleted(null)
    if (await changes.restore(stop.id)) focusIfLost({ stop: stop.id, part: 'name' })
    else setDeleted(stop)
  }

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
            landingBefore={
              isLanding && spot.dayIndex === dayIndex
                ? (otherStops(day, move.stop.id)[spot.index] ?? null)
                : undefined
            }
            isLandingFollowed={move?.by === 'keyboard'}
            footer={
              <AddStop
                dayNumber={dayIndex + 1}
                canAddStop={canAddStop}
                onAddStop={(name) => void changes.add(day.id, name)}
              />
            }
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
            onUndo={() => void undoDelete(deleted)}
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
          onSave={(fields) => saveStop(opened.id, fields)}
          onDelete={() => deleteStop(opened)}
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
