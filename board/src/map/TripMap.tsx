import type { Location, OperationId, Stop, Trip } from '@waypoint/core'
import { idKey } from '@waypoint/core'
import type { LngLat } from 'maplibre-gl'
import { MapPinPlus } from 'lucide-react'
import { useRef, useState } from 'react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { MAX_STOPS } from '@/limits'
import { isLocated, toLngLat, toLocation } from '@/map/location'
import { NameStop } from '@/map/NameStop'
import { OpenedStop } from '@/map/OpenedStop'
import { Pin, PinIcon } from '@/map/Pin'
import { placedStops } from '@/map/placedStops'
import { StopLists } from '@/map/StopLists'
import { useAim } from '@/map/useAim'
import { useBaseMap } from '@/map/useBaseMap'
import { useMap } from '@/map/useMap'
import type { NameOf } from '@/trip/MemberNames'
import { isSameId } from '@/trip/places'
import { SizeLimits } from '@/trip/SizeLimits'
import { stopChanges } from '@/trip/stopChanges'
import { stopName } from '@/trip/stopName'
import type { TripSync } from '@/trip/TripSync'
import { VoteTally } from '@/trip/Votes'

/** What the next dropped pin is for: a new stop, or the one with this ID. */
type Aim = 'new' | OperationId

interface Props {
  trip: Trip
  sync: TripSync
  userId: string
  nameOf: NameOf
  canEdit: boolean
}

/** Every stop with a location as a pin, and for editors what changes locations. */
export function TripMap({ trip, sync, userId, nameOf, canEdit }: Props) {
  const changes = stopChanges(sync)
  const stops = placedStops(trip)
  const located = stops.map(({ stop }) => stop).filter(isLocated)
  const { setContainer, openMap, hasFailed } = useMap(located.map(({ location }) => location))
  const { isMissing, retry } = useBaseMap(openMap)
  const [aim, setAim] = useState<Aim | null>(null)
  const [unnamed, setUnnamed] = useState<Location | null>(null)
  const [opened, setOpened] = useState<Stop | null>(null)
  const [announcement, announce] = useState('')
  const openedBy = useRef<HTMLElement | null>(null)

  const find = (id: OperationId) => stops.find(({ stop }) => isSameId(stop.id, id))
  const aimedStop = aim && aim !== 'new' ? find(aim)?.stop : undefined
  const isAiming = canEdit && (aim === 'new' || aimedStop !== undefined)
  const canAddStop = stops.length < MAX_STOPS

  // The dialog keeps showing the last version of a stop that someone deletes.
  const openedNow = opened && find(opened.id)
  if (openedNow && openedNow.stop !== opened) setOpened(openedNow.stop)

  const focusMap = () => openMap?.map.getCanvas().focus()

  function startAim(next: Aim) {
    setAim(next)
    focusMap()
  }

  function stopAim() {
    setAim(null)
    focusMap()
  }

  async function drop(point: LngLat) {
    const location = toLocation(point)
    if (aimedStop) {
      if (!(await changes.setLocation(aimedStop.id, location))) return
      announce(`Placed ${stopName(aimedStop)} on the map.`)
    } else setUnnamed(location)
    stopAim()
  }

  useAim(openMap, isAiming, { onDrop: (point) => void drop(point), onStop: stopAim })

  async function addStop(name: string, location: Location) {
    const isSaved = await changes.add(null, name, location)
    if (isSaved) {
      setUnnamed(null)
      announce(`Added ${name} to Ideas.`)
    }
    return isSaved
  }

  function open(stop: Stop, button: HTMLElement) {
    openedBy.current = button
    setOpened(stop)
  }

  function showOnMap({ location }: Stop) {
    if (location) openMap?.map.easeTo({ center: toLngLat(location) })
  }

  function movePin(stop: Stop) {
    setOpened(null)
    openedBy.current = null
    setAim(stop.id)
    showOnMap(stop)
  }

  async function removeLocation(stop: Stop) {
    const isSaved = await changes.setLocation(stop.id, null)
    if (isSaved) {
      setOpened(null)
      announce(`Removed ${stopName(stop)} from the map.`)
    }
    return isSaved
  }

  function onCloseAutoFocus(event: Event) {
    event.preventDefault()
    if (openedBy.current?.isConnected) openedBy.current.focus()
    else focusMap()
    openedBy.current = null
  }

  return (
    <div className="flex flex-col gap-4">
      {canEdit && <SizeLimits trip={trip} />}
      {canEdit &&
        (isAiming ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="basis-full">
              {aimedStop ? `Where is ${stopName(aimedStop)}?` : 'Where is the new stop?'} Click its
              place, or move the map until the pin is there. The arrow keys move the map, and plus
              and minus zoom.
            </p>
            <Button onClick={() => openMap && void drop(openMap.map.getCenter())}>
              Drop the pin here
            </Button>
            <Button variant="ghost" onClick={stopAim}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            className="self-start"
            disabled={!openMap || !canAddStop}
            onClick={() => startAim('new')}
          >
            <MapPinPlus />
            Add a stop on the map
          </Button>
        ))}
      {hasFailed && (
        <Alert>
          <AlertTitle>The map cannot be shown in this browser.</AlertTitle>
          <AlertDescription>Reload the page to try again. Your stops are below.</AlertDescription>
        </Alert>
      )}
      {isMissing && (
        <Alert>
          <AlertTitle>The base map needs a connection, and some of it is missing.</AlertTitle>
          <AlertDescription>Your pins and the names of your stops are still here.</AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={retry}>
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        {!hasFailed && (
          <div className="relative h-[60svh] min-h-80 overflow-hidden rounded-lg border bg-muted has-[canvas:focus-visible]:ring-3 has-[canvas:focus-visible]:ring-ring/50">
            <div ref={setContainer} className="size-full" />
            {isAiming && (
              <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-full">
                <PinIcon />
              </div>
            )}
          </div>
        )}
        <StopLists
          stops={stops}
          onOpen={(stop, button) => {
            showOnMap(stop)
            open(stop, button)
          }}
          onPlace={canEdit ? ({ id }) => startAim(id) : null}
          canPlace={openMap !== null}
        />
      </div>
      {openMap &&
        located.map((stop) => (
          <Pin
            key={idKey(stop.id)}
            openMap={openMap}
            stop={stop}
            isMoving={stop === aimedStop}
            isDisabled={isAiming}
            onOpen={(button) => open(stop, button)}
          />
        ))}
      <output aria-label="Map changes" className="sr-only">
        {announcement}
      </output>
      {unnamed && (
        <NameStop
          canAddStop={canAddStop}
          onSave={(name) => addStop(name, unnamed)}
          onClose={() => setUnnamed(null)}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
      {opened && (
        <OpenedStop
          stop={opened}
          place={openedNow?.place ?? null}
          votes={<VoteTally stop={opened} userId={userId} nameOf={nameOf} />}
          locationActions={
            canEdit
              ? { onMove: () => movePin(opened), onRemove: () => removeLocation(opened) }
              : null
          }
          onClose={() => setOpened(null)}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </div>
  )
}
