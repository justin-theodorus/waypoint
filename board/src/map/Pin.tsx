import { cn } from 'cn'
import { MapPin } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { type LocatedStop, toLngLat } from '@/map/location'
import type { OpenMap } from '@/map/useMap'
import { stopName } from '@/trip/stopName'

interface Props {
  openMap: OpenMap
  stop: LocatedStop
  /** Whether it is about to get another location. */
  isMoving: boolean
  /** Whether a click is meant for the map below it. */
  isDisabled: boolean
  onOpen: (button: HTMLElement) => void
}

/** A stop on the map, with its name. */
export function Pin({ openMap, stop, isMoving, isDisabled, onOpen }: Props) {
  const { map, maplibre } = openMap
  const [element] = useState(createElement)
  const [longitude, latitude] = toLngLat(stop.location)

  useEffect(() => {
    const marker = new maplibre.Marker({ element, anchor: 'bottom' })
    marker.setLngLat([longitude, latitude]).addTo(map)
    return () => void marker.remove()
  }, [maplibre, map, element, longitude, latitude])

  const name = stopName(stop)
  return createPortal(
    <Button
      variant="ghost"
      aria-label={`Pin for ${name}`}
      disabled={isDisabled}
      className={cn(
        'pointer-events-auto relative block h-auto p-0 hover:bg-transparent disabled:opacity-100',
        isMoving && 'disabled:opacity-40',
      )}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <PinIcon />
      <span className="absolute top-full left-1/2 max-w-32 -translate-x-1/2 truncate rounded-sm bg-background/85 px-1 text-xs text-foreground">
        {name}
      </span>
    </Button>,
    element,
  )
}

/** Its tip is in the middle of its lower edge. */
export const PinIcon = () => (
  <MapPin className="-mb-[3px] block size-9 fill-primary stroke-background stroke-[1.5]" />
)

function createElement() {
  const element = document.createElement('div')
  element.className = 'pointer-events-none hover:z-1 focus-within:z-1'
  return element
}
