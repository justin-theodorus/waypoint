import type { Location } from '@waypoint/core'
import type { Map, StyleSpecification } from 'maplibre-gl'
import { useEffect, useState } from 'react'
import { toLngLat } from '@/map/location'

type MapLibre = typeof import('@/map/maplibre')

export interface OpenMap {
  readonly maplibre: MapLibre
  readonly map: Map
}

/** Pins need a style to stand on, also while the base map is not there. */
const EMPTY_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [] }
const WHOLE_WORLD = { center: [0, 20], zoom: 1 } satisfies {
  center: [number, number]
  zoom: number
}
const AROUND_PINS = { padding: 64, maxZoom: 14 }

/** Opens a map without a base map in an element, around the locations that are there at first. */
export function useMap(locations: readonly Location[]) {
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const [openMap, setOpenMap] = useState<OpenMap | null>(null)
  const [hasFailed, setHasFailed] = useState(false)
  const [firstLocations] = useState(locations)

  useEffect(() => {
    if (!container) return
    let isClosed = false
    let map: Map | null = null

    async function open(element: HTMLElement) {
      try {
        const maplibre = await import('@/map/maplibre')
        if (isClosed) return
        map = createMap(maplibre, element, firstLocations)
        setOpenMap({ maplibre, map })
      } catch (error) {
        console.error('the map could not be opened', error)
        setHasFailed(true)
      }
    }

    void open(container)
    return () => {
      isClosed = true
      map?.remove()
      setOpenMap(null)
    }
  }, [container, firstLocations])

  return { setContainer, openMap, hasFailed }
}

function createMap(maplibre: MapLibre, container: HTMLElement, locations: readonly Location[]) {
  const bounds = new maplibre.LngLatBounds()
  for (const location of locations) bounds.extend(toLngLat(location))
  const map = new maplibre.Map({
    container,
    style: EMPTY_STYLE,
    dragRotate: false,
    touchPitch: false,
    ...(bounds.isEmpty() ? WHOLE_WORLD : { bounds, fitBoundsOptions: AROUND_PINS }),
  })
  map.touchZoomRotate.disableRotation()
  map.keyboard.disableRotation()
  map.addControl(new maplibre.NavigationControl({ showCompass: false }))
  return map
}
