/** MapLibre, ready to use. It is large, so import this file only when a map is opened. */
import 'maplibre-gl/dist/maplibre-gl.css'
import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

setWorkerUrl(workerUrl)

export { AJAXError, LngLatBounds, Map, Marker, NavigationControl } from 'maplibre-gl'
