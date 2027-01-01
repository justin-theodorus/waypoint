import type { LngLat } from 'maplibre-gl'
import { useEffect, useEffectEvent } from 'react'
import type { OpenMap } from '@/map/useMap'

/** While aiming, a click drops the pin there, Enter in the middle of the map, and Escape stops. */
export function useAim(
  openMap: OpenMap | null,
  isAiming: boolean,
  actions: { onDrop: (point: LngLat) => void; onStop: () => void },
) {
  const onDrop = useEffectEvent(actions.onDrop)
  const onStop = useEffectEvent(actions.onStop)

  useEffect(() => {
    if (!openMap || !isAiming) return
    const { map } = openMap
    const canvas = map.getCanvas()

    function onKeyDown(event: KeyboardEvent) {
      // The key may still be down from the button that started this.
      if (event.repeat) return
      if (event.key === 'Enter') {
        // Otherwise the same key press also submits the dialog that opens.
        event.preventDefault()
        onDrop(map.getCenter())
      }
      if (event.key === 'Escape') onStop()
    }

    const clicks = map.on('click', ({ lngLat }) => onDrop(lngLat))
    canvas.addEventListener('keydown', onKeyDown)
    canvas.style.cursor = 'crosshair'
    return () => {
      clicks.unsubscribe()
      canvas.removeEventListener('keydown', onKeyDown)
      canvas.style.cursor = ''
    }
  }, [openMap, isAiming])
}
