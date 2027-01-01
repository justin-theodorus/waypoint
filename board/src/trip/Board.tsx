import type { Day, OperationId, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import { Plus } from 'lucide-react'
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { MAX_DAYS, MAX_STOPS } from '@/limits'
import type { Target } from '@/presence/presence'
import { useDoing } from '@/presence/usePlaceFinder'
import { AddStop } from '@/trip/AddStop'
import { type DayLanding, dayMoves, otherDays } from '@/trip/dayMoves'
import { DeletedNotice } from '@/trip/DeletedNotice'
import { DragArea } from '@/trip/DragArea'
import { EditableDay } from '@/trip/EditableDay'
import { IdeasColumn } from '@/trip/IdeasColumn'
import { LandingLine } from '@/trip/LandingLine'
import { allStops, findStop, isSameId, type Landing, otherStops } from '@/trip/places'
import { SizeLimits } from '@/trip/SizeLimits'
import type { ShowRequest, StopPart } from '@/trip/showing'
import { StopCard } from '@/trip/StopCard'
import { type FieldChange, stopChanges } from '@/trip/stopChanges'
import { StopEditor } from '@/trip/StopEditor'
import { stopMoves } from '@/trip/stopMoves'
import { stopName } from '@/trip/stopName'
import { hasDay, tripChanges } from '@/trip/tripChanges'
import type { TripSync } from '@/trip/TripSync'
import type { NameOf } from '@/trip/MemberNames'
import { type Means, useMove } from '@/trip/useMove'
import { Votes } from '@/trip/Votes'

type Deleted =
  | { readonly type: 'stop'; readonly stop: Stop }
  | { readonly type: 'day'; readonly day: Day; readonly number: number }

interface Props {
  trip: Trip
  sync: TripSync
  userId: string
  nameOf: NameOf
}

/** Ideas and the days of a trip, and everything that changes them. */
export function Board({ trip, sync, userId, nameOf }: Props) {
  const changes = stopChanges(sync)
  const dayChanges = tripChanges(sync)
  const stopHelpId = useId()
  const dayHelpId = useId()
  const undoButton = useRef<HTMLButtonElement>(null)
  const isUndoNext = useRef(false)
  const [announcement, announce] = useState('')
  const [opened, setOpened] = useState<Stop | null>(null)
  const [deleted, setDeleted] = useState<Deleted | null>(null)
  const [showRequest, setShowRequest] = useState<ShowRequest | null>(null)
  const clearShowRequest = useCallback(() => setShowRequest(null), [setShowRequest])
  /** Show what was changed, and focus it unless the user has gone elsewhere meanwhile. */
  function showChanged(id: OperationId, part: StopPart) {
    setShowRequest({ id, focus: isFocusLost() ? part : null })
  }

  // A deleted day takes the focus with it.
  useEffect(() => {
    if (deleted && isFocusLost()) undoButton.current?.focus()
  }, [deleted])

  async function onMoveStop(stop: OperationId, landing: Landing, by: Means) {
    await changes.move(stop, landing)
    // Only now is there a card to focus where it landed.
    if (by === 'keyboard') showChanged(stop, 'handle')
  }

  async function onMoveDay(day: OperationId, landing: DayLanding, by: Means) {
    const isMoved = await dayChanges.moveDay(day, landing)
    if (isMoved && by === 'keyboard') showChanged(day, 'handle')
  }

  const stopMove = useMove(stopMoves, {
    trip,
    announce,
    onMove: (stop, landing, by) => void onMoveStop(stop, landing, by),
  })
  const dayMove = useMove(dayMoves, {
    trip,
    announce,
    onMove: (day, landing, by) => void onMoveDay(day, landing, by),
  })

  function liftStop(stop: Stop) {
    dayMove.cancel()
    stopMove.lift(stop, 'keyboard')
  }

  function liftDay(day: Day) {
    stopMove.cancel()
    dayMove.lift(day, 'keyboard')
  }

  const { move: movingDay, target: dayTarget } = dayMove
  const dragging: Target | null = stopMove.move
    ? { type: 'stop', id: stopMove.move.moved.id }
    : movingDay && { type: 'day', id: movingDay.moved.id }
  useDoing({ dragging, opened: opened && { type: 'stop', id: opened.id }, canPoint: true })

  // The editor keeps showing the last version of a stop that someone deletes.
  const openedNow = opened && findStop(trip, opened.id)
  if (openedNow && openedNow !== opened) setOpened(openedNow)

  const canAddStop = allStops(trip).length < MAX_STOPS
  const canAddDay = trip.days.length < MAX_DAYS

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
      setDeleted({ type: 'stop', stop })
    }
    return isSaved
  }

  async function deleteDay(day: Day, number: number) {
    if (await dayChanges.deleteDay(day.id)) setDeleted({ type: 'day', day, number })
  }

  async function undoDelete(last: Deleted) {
    setDeleted(null)
    const isRestored =
      last.type === 'stop'
        ? await changes.restore(last.stop.id)
        : await dayChanges.restoreDay(last.day.id)
    if (!isRestored) setDeleted(last)
    else if (last.type === 'stop') showChanged(last.stop.id, 'name')
    else showChanged(last.day.id, 'handle')
  }

  async function addDay(before: OperationId | null) {
    const day = await dayChanges.addDay(before)
    if (!day) return
    setShowRequest({ id: day, focus: null })
    const index = sync.getState().trip?.days.findIndex(({ id }) => isSameId(id, day)) ?? -1
    if (index >= 0) announce(`Added Day ${index + 1}.`)
  }

  const requestFor = (id: OperationId) =>
    showRequest && isSameId(showRequest.id, id) ? showRequest : null

  function renderStop(stop: Stop) {
    const { move } = stopMove
    const isMoving = move !== null && isSameId(move.moved.id, stop.id)
    return (
      <StopCard
        key={idKey(stop.id)}
        stop={stop}
        isMoving={isMoving}
        isLifted={isMoving && move.by === 'keyboard'}
        moveHelpId={stopHelpId}
        votes={
          <Votes
            stop={stop}
            userId={userId}
            nameOf={nameOf}
            onVote={(value) => void changes.vote(stop.id, value)}
          />
        }
        showRequest={requestFor(stop.id)}
        onShown={clearShowRequest}
        onOpen={() => setOpened(stop)}
        onLift={() => liftStop(stop)}
        onDrop={() => stopMove.drop()}
      />
    )
  }

  /** What a day needs to show its stops, or Ideas if the index is null. */
  function stopListProps(dayIndex: number | null) {
    const { move, target } = stopMove
    const isTarget = move && target?.dayIndex === dayIndex
    return {
      landingBefore: isTarget
        ? (otherStops(trip, dayIndex, move.moved.id)[target.index] ?? null)
        : undefined,
      isLandingFollowed: move?.by === 'keyboard',
      children: renderStop,
    }
  }

  function renderAddStop(day: OperationId | null, dayNumber: number | null) {
    return (
      <AddStop
        dayNumber={dayNumber}
        canAddStop={canAddStop}
        onAddStop={(name) => void changes.add(day, name)}
      />
    )
  }

  function renderDay(day: Day, dayIndex: number) {
    const { move } = dayMove
    const isMoving = move !== null && isSameId(move.moved.id, day.id)
    return (
      <EditableDay
        day={day}
        number={dayIndex + 1}
        isMoving={isMoving}
        isLifted={isMoving && move.by === 'keyboard'}
        moveHelpId={dayHelpId}
        showRequest={requestFor(day.id)}
        onShown={clearShowRequest}
        canAddDay={canAddDay}
        onLift={() => liftDay(day)}
        onDrop={() => dayMove.drop()}
        footer={renderAddStop(day.id, dayIndex + 1)}
        onAddDayBefore={() => void addDay(day.id)}
        onDelete={() => void deleteDay(day, dayIndex + 1)}
        {...stopListProps(dayIndex)}
      />
    )
  }

  const dayLandingBefore =
    movingDay && dayTarget !== null
      ? (otherDays(trip, movingDay.moved.id)[dayTarget] ?? null)
      : undefined
  const dayLanding = <LandingLine of="day" isFollowed={movingDay?.by === 'keyboard'} />

  return (
    <>
      <SizeLimits trip={trip} />
      <p id={stopHelpId} hidden>
        Press Space to pick up the stop, the arrow keys to move it, Space again to drop it, or
        Escape to put it back.
      </p>
      <p id={dayHelpId} hidden>
        Press Space to pick up the day with its stops, the left and right arrow keys to move it,
        Space again to drop it, or Escape to put it back.
      </p>
      <DragArea trip={trip} stopMove={stopMove} dayMove={dayMove}>
        <IdeasColumn
          stops={trip.ideas}
          footer={renderAddStop(null, null)}
          {...stopListProps(null)}
        />
        {trip.days.map((day, dayIndex) => (
          <Fragment key={idKey(day.id)}>
            {dayLandingBefore === day && dayLanding}
            {renderDay(day, dayIndex)}
          </Fragment>
        ))}
        {dayLandingBefore === null && dayLanding}
        <Button
          variant="outline"
          className="shrink-0"
          disabled={!canAddDay}
          onClick={() => void addDay(null)}
        >
          <Plus />
          Add a day
        </Button>
      </DragArea>
      <output aria-label="Moves" aria-live="assertive" className="sr-only">
        {announcement}
      </output>
      <output className="pointer-events-none fixed inset-x-4 bottom-4 flex justify-center">
        {deleted && !isOnTrip(trip, deleted) && (
          <DeletedNotice
            text={describeDeleted(deleted)}
            canRestore={deleted.type === 'stop' ? canAddStop : canAddDay}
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
            else setShowRequest({ id: opened.id, focus: 'name' })
            isUndoNext.current = false
          }}
        />
      )}
    </>
  )
}

function isFocusLost(): boolean {
  const { activeElement } = document
  return !activeElement || activeElement === document.body
}

function isOnTrip(trip: Trip, deleted: Deleted): boolean {
  return deleted.type === 'stop'
    ? findStop(trip, deleted.stop.id) !== undefined
    : hasDay(trip, deleted.day.id)
}

function describeDeleted(deleted: Deleted): string {
  if (deleted.type === 'stop') return `Deleted ${stopName(deleted.stop)}.`
  const stops = deleted.day.stops.length > 0 ? ' Its stops are in Ideas.' : ''
  return `Deleted Day ${deleted.number}.${stops}`
}
