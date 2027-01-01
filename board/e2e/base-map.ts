import type { BrowserContext } from '@playwright/test'

const ADDRESS = 'https://tiles.openfreemap.org'

/** As OpenFreeMap sends it. MapLibre takes the attribution from here. */
const tilesOf = (address: string) => ({
  tilejson: '3.0.0',
  tiles: [`${address}/planet/{z}/{x}/{y}.pbf`],
  minzoom: 0,
  maxzoom: 14,
  attribution:
    '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
})

const styleOf = (address: string) => ({
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: `${address}/planet` } },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': '#dfe8d8' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' },
  ],
})

/** Answers for the tile server in every page of one browser, with an empty world. */
export class BaseMap {
  /** Whether the tile server cannot be reached. */
  isDown = false
  /** Whether only the tiles are missing. */
  isWithoutTiles = false
  /** What was asked for and answered. */
  readonly answered: string[] = []

  static async of(context: BrowserContext, address = ADDRESS): Promise<BaseMap> {
    const baseMap = new BaseMap()
    await context.route(`${address}/**`, async (route) => {
      const path = route.request().url().slice(address.length)
      const isTile = path.endsWith('.pbf')
      if (baseMap.isDown || (baseMap.isWithoutTiles && isTile)) {
        await route.abort('internetdisconnected')
        return
      }
      baseMap.answered.push(path)
      const headers = { 'access-control-allow-origin': '*' }
      if (isTile) await route.fulfill({ headers, body: '' })
      else
        await route.fulfill({
          headers,
          json: path === '/planet' ? tilesOf(address) : styleOf(address),
        })
    })
    return baseMap
  }
}
