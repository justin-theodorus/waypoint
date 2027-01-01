import type { ErrorEvent, StyleSpecification } from 'maplibre-gl'
import { useCallback, useEffect, useState } from 'react'
import type { OpenMap } from '@/map/useMap'

const STYLE_URL =
  import.meta.env.WAYPOINT_MAP_STYLE_URL || 'https://tiles.openfreemap.org/styles/liberty'

/** Puts the base map under the pins, and says whether some of it could not be loaded. */
export function useBaseMap(openMap: OpenMap | null) {
  const [isMissing, setIsMissing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((count) => count + 1), [])

  useEffect(() => {
    if (!openMap) return
    const { map, maplibre } = openMap
    const loading = new AbortController()

    function onError({ error }: ErrorEvent) {
      if (error instanceof maplibre.AJAXError) setIsMissing(true)
      else console.error(error)
    }

    // MapLibre would drop the base map that is there before it knows that it can load another.
    async function load() {
      try {
        const style = await loadStyle(loading.signal)
        setIsMissing(false)
        map.setStyle(style, { diff: false })
      } catch (error) {
        if (loading.signal.aborted) return
        console.warn('the base map could not be loaded', error)
        setIsMissing(true)
      }
    }

    map.on('error', onError)
    void load()
    return () => {
      loading.abort()
      map.off('error', onError)
    }
  }, [openMap, attempt])

  useEffect(() => {
    if (!isMissing) return
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [isMissing, retry])

  return { isMissing, retry }
}

async function loadStyle(signal: AbortSignal): Promise<StyleSpecification> {
  const response = await fetch(STYLE_URL, { signal })
  if (!response.ok) throw new Error(`${STYLE_URL} answered ${response.status}`)
  const style = (await response.json()) as StyleSpecification
  signal.throwIfAborted()
  if (style.version !== 8) throw new Error(`${STYLE_URL} did not answer with a style`)
  return style
}
