import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from '@playwright/test'
import { BaseMap } from './base-map.ts'
import { HostedBoard } from './hosted-board.ts'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addIdea,
  addStop,
  changeRole,
  connection,
  createTrip,
  day,
  deleteStop,
  editor,
  newEmail,
  openBrowser,
  openSharedTrip,
  save,
  signIn,
  stopsInIdeas,
} from './trips.ts'

const openMap = (page: Page) => page.getByRole('tab', { name: 'Map' }).click()
const openPlan = (page: Page) => page.getByRole('tab', { name: 'Plan' }).click()

const map = (page: Page) => page.getByRole('region', { name: 'Map', exact: true })
const pin = (page: Page, stop: string) =>
  page.getByRole('button', { name: `Pin for ${stop}`, exact: true })
const onMap = (page: Page) =>
  page.getByRole('list', { name: 'On the map', exact: true }).getByRole('listitem')
const notOnMap = (page: Page) =>
  page.getByRole('list', { name: 'Not on the map', exact: true }).getByRole('listitem')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const missing = (page: Page) => page.getByText('The base map needs a connection')
const announcement = (page: Page) => page.getByRole('status', { name: 'Map changes' })

/** How far a pin's tip is from this point of the map, in pixels from its middle. */
async function distanceFrom(page: Page, stop: string, offset: { x: number; y: number }) {
  const [area, box] = await Promise.all([boxOf(map(page)), boxOf(pin(page, stop))])
  const x = box.x + box.width / 2 - (area.x + area.width / 2 + offset.x)
  const y = box.y + box.height - (area.y + area.height / 2 + offset.y)
  return Math.hypot(x, y)
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('not shown')
  return box
}

async function clickMap(page: Page, offset: { x: number; y: number }) {
  const { width, height } = await boxOf(map(page))
  await map(page).click({ position: { x: width / 2 + offset.x, y: height / 2 + offset.y } })
}

async function dropPin(page: Page, name: string, offset = { x: 0, y: 0 }) {
  await button(page, 'Add a stop on the map').click()
  await clickMap(page, offset)
  await editor(page).getByLabel('Name').fill(name)
  await save(page)
  await expect(pin(page, name)).toBeVisible()
}

/** Two editors who have the map of the same trip open. */
async function openSharedMap(browser: Browser, server: RunningServer): Promise<[Page, Page]> {
  const pages = await openSharedTrip(browser, server)
  for (const page of pages) {
    await BaseMap.of(page.context())
    await openMap(page)
    await expect(map(page)).toBeVisible()
  }
  return pages
}

/** An owner who has the map of a new trip open. */
async function openOwnMap(browser: Browser, server: RunningServer) {
  const page = await openBrowser(browser, server, newEmail())
  const baseMap = await BaseMap.of(page.context())
  const tripId = await createTrip(page)
  await page.goto(`/trips/${tripId}`)
  await openMap(page)
  await expect(map(page)).toBeVisible()
  return { page, baseMap, tripId }
}

test('a pin dropped on the map becomes a stop in Ideas', async ({ browser, server }) => {
  const [ada, grace] = await openSharedMap(browser, server)

  await button(ada, 'Add a stop on the map').click()
  await clickMap(ada, { x: 80, y: -60 })
  await expect(editor(ada)).toContainText('Ideas')
  await expect(stopsInIdeas(grace)).toHaveCount(0)
  await editor(ada).getByLabel('Name').fill('Belém Tower')
  await save(ada)

  for (const page of [ada, grace]) {
    await expect(pin(page, 'Belém Tower')).toBeVisible()
    await expect(onMap(page)).toHaveText(['Belém TowerIdeas'])
  }
  expect(await distanceFrom(ada, 'Belém Tower', { x: 80, y: -60 })).toBeLessThan(5)
  await openPlan(grace)
  await expect(stopsInIdeas(grace)).toHaveText([/^Belém Tower/])
})

test('a dropped pin without a name adds nothing', async ({ browser, server }) => {
  const { page } = await openOwnMap(browser, server)
  await button(page, 'Add a stop on the map').click()
  await clickMap(page, { x: 0, y: 0 })
  await editor(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(editor(page)).toHaveCount(0)
  await expect(button(page, 'Add a stop on the map')).toBeEnabled()

  // Outside of adding a stop, a click only looks around.
  await clickMap(page, { x: 30, y: 30 })
  await expect(editor(page)).toHaveCount(0)
  await openPlan(page)
  await expect(stopsInIdeas(page)).toHaveCount(0)
})

test('a stop gets a location, moves on the map and loses its location again', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedMap(browser, server)
  await openPlan(ada)
  await addStop(ada, 2, 'Sintra')
  await openMap(ada)
  await expect(notOnMap(ada)).toHaveText(['SintraDay 2Place'])

  await button(ada, 'Place Sintra on the map').click()
  await clickMap(ada, { x: -100, y: 20 })
  await expect(pin(grace, 'Sintra')).toBeVisible()
  expect(await distanceFrom(ada, 'Sintra', { x: -100, y: 20 })).toBeLessThan(5)
  const before = await boxOf(pin(grace, 'Sintra'))

  await pin(ada, 'Sintra').click()
  await editor(ada).getByRole('button', { name: 'Move pin' }).click()
  await expect(editor(ada)).toHaveCount(0)
  // The map comes to where the pin is, and what matters is where it is dropped.
  await expect.poll(() => distanceFrom(ada, 'Sintra', { x: 0, y: 0 })).toBeLessThan(5)
  await clickMap(ada, { x: 120, y: 50 })
  await expect.poll(() => distanceFrom(ada, 'Sintra', { x: 120, y: 50 })).toBeLessThan(5)
  await expect
    .poll(async () => (await boxOf(pin(grace, 'Sintra'))).x - before.x)
    .toBeGreaterThan(100)

  await pin(ada, 'Sintra').click()
  await editor(ada).getByRole('button', { name: 'Remove location' }).click()
  for (const page of [ada, grace]) {
    await expect(pin(page, 'Sintra')).toHaveCount(0)
    await expect(notOnMap(page)).toHaveText([/^Sintra/])
  }
  await openPlan(grace)
  await expect(day(grace, 2)).toContainText('Sintra')
})

test('opening a pin shows its stop, also to a viewer', async ({ browser, server }) => {
  const { page: ada, tripId } = await openOwnMap(browser, server)
  await dropPin(ada, 'Time Out Market')
  await openPlan(ada)
  await button(ada, 'Time Out Market').click()
  await editor(ada).getByLabel('Time').fill('12:30')
  await editor(ada).getByLabel('Notes').fill('Go before the crowds')
  await editor(ada).getByLabel('Link').fill('timeout.com/market')
  await save(ada)
  const viewerEmail = newEmail()
  const viewer = await openBrowser(browser, server, viewerEmail)
  await server.addMember(tripId, viewerEmail, 'viewer')
  await BaseMap.of(viewer.context())
  await viewer.goto(`/trips/${tripId}`)

  for (const page of [ada, viewer]) {
    await openMap(page)
    await pin(page, 'Time Out Market').click()
    await expect(editor(page)).toContainText('Time Out Market')
    for (const detail of ['Ideas', '12:30', 'Go before the crowds', 'timeout.com']) {
      await expect(editor(page)).toContainText(detail)
    }
  }
  await expect(editor(viewer).getByRole('button')).toHaveText(['Close'])
  await viewer.keyboard.press('Escape')
  await expect(pin(viewer, 'Time Out Market')).toBeFocused()
  await expect(button(viewer, 'Add a stop on the map')).toHaveCount(0)
})

test('a stop that someone deletes while it is open says so', async ({ browser, server }) => {
  const [ada, grace] = await openSharedMap(browser, server)
  await dropPin(ada, 'Alfama')
  await pin(grace, 'Alfama').click()
  await openPlan(ada)
  await button(ada, 'Alfama').click()
  await editor(ada).getByRole('button', { name: 'Delete stop' }).click()
  await expect(editor(grace)).toContainText('Someone deleted this stop.')
  await expect(editor(grace).getByRole('button', { name: 'Move pin' })).toBeDisabled()
  await expect(pin(grace, 'Alfama')).toHaveCount(0)
})

test('a stop that is deleted and restored is not placed by the next click', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedMap(browser, server)
  await openPlan(grace)
  await addIdea(grace, 'Sintra')
  await button(ada, 'Place Sintra on the map').click()
  await expect(button(ada, 'Drop the pin here')).toBeVisible()
  await deleteStop(grace, 'Sintra')
  await expect(button(ada, 'Drop the pin here')).toHaveCount(0)
  await button(grace, 'Undo').click()
  await expect(notOnMap(ada)).toHaveText([/^Sintra/])
  await expect(button(ada, 'Add a stop on the map')).toBeVisible()
})

test('someone who becomes a viewer cannot finish adding a stop', async ({ browser, server }) => {
  const { page: ada, tripId } = await openOwnMap(browser, server)
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  await server.addMember(tripId, graceEmail, 'editor')
  await BaseMap.of(grace.context())
  await grace.goto(`/trips/${tripId}`)
  await openMap(grace)
  await button(grace, 'Add a stop on the map').click()
  // The second click of a double click does not take the pin back.
  await map(grace).dblclick()
  await expect(editor(grace).getByLabel('Name')).toBeVisible()
  await changeRole(ada, tripId, graceEmail, 'viewer')
  await expect(editor(grace)).toHaveCount(0)
  await expect(button(grace, 'Add a stop on the map')).toHaveCount(0)
})

test('the keyboard is enough to add, open and move a stop', async ({ browser, server }) => {
  const { page } = await openOwnMap(browser, server)
  const { keyboard } = page

  await button(page, 'Add a stop on the map').focus()
  await keyboard.press('Enter')
  await expect(map(page)).toBeFocused()
  await keyboard.press('Escape')
  await expect(button(page, 'Drop the pin here')).toHaveCount(0)

  await button(page, 'Add a stop on the map').focus()
  await keyboard.press('Enter')
  await keyboard.press('ArrowRight')
  await keyboard.press('Enter')
  await keyboard.type('Cabo da Roca')
  await keyboard.press('Enter')
  await expect(pin(page, 'Cabo da Roca')).toBeVisible()
  await expect(announcement(page)).toHaveText('Added Cabo da Roca to Ideas.')
  await expect(map(page)).toBeFocused()

  // The pins follow the map.
  await keyboard.press('Tab')
  await expect(pin(page, 'Cabo da Roca')).toBeFocused()
  await keyboard.press('Enter')
  await expect(editor(page)).toContainText('Cabo da Roca')
  await editor(page).getByRole('button', { name: 'Move pin' }).focus()
  await keyboard.press('Enter')
  await expect(map(page)).toBeFocused()
  await expect.poll(() => distanceFrom(page, 'Cabo da Roca', { x: 0, y: 0 })).toBeLessThan(5)
  await keyboard.press('ArrowDown')
  await expect.poll(() => distanceFrom(page, 'Cabo da Roca', { x: 0, y: -100 })).toBeLessThan(5)
  await button(page, 'Drop the pin here').focus()
  await keyboard.press('Enter')
  await expect(announcement(page)).toHaveText('Placed Cabo da Roca on the map.')
  expect(await distanceFrom(page, 'Cabo da Roca', { x: 0, y: 0 })).toBeLessThan(5)
})

test('the map fits again after another tab was open', async ({ browser, server }) => {
  const { page } = await openOwnMap(browser, server)
  await dropPin(page, 'Alfama')
  await page.getByRole('tab', { name: 'Expenses' }).click()
  await expect(pin(page, 'Alfama')).toBeHidden()
  await page.setViewportSize({ width: 600, height: 900 })
  await openMap(page)
  await expect.poll(async () => (await boxOf(map(page))).width).toBeLessThan(600)
  await expect.poll(() => distanceFrom(page, 'Alfama', { x: 0, y: 0 })).toBeLessThan(5)
})

test('locations are sent as whole millionths of a degree', async ({ browser, server }) => {
  const page = await openBrowser(browser, server, newEmail())
  await BaseMap.of(page.context())
  const link = await SyncLink.of(page.context())
  await page.goto(`/trips/${await createTrip(page)}`)
  await openMap(page)
  await dropPin(page, 'Sintra', { x: -37, y: -53 })

  const sent = link.sentChanges().filter(({ type }) => type === 'set_stop_location')
  expect(sent).toHaveLength(1)
  const location = sent[0]?.location as Record<'latitude_e6' | 'longitude_e6', number>
  expect(Object.values(location).every(Number.isInteger)).toBe(true)
  // The map starts at 20 degrees north and 0 degrees east, and the pin is up and left from there.
  expect(location.latitude_e6).toBeGreaterThan(20_000_000)
  expect(location.longitude_e6).toBeLessThan(0)
  await expect.poll(() => link.acknowledged().length).toBe(link.sent().length)
})

test('the base map credits its makers, and comes back after an outage', async ({
  browser,
  server,
}) => {
  const page = await openBrowser(browser, server, newEmail())
  const baseMap = await BaseMap.of(page.context())
  baseMap.isDown = true
  await page.goto(`/trips/${await createTrip(page)}`)
  await openMap(page)
  await expect(missing(page)).toBeVisible()
  await dropPin(page, 'Alfama')

  // Trying again, but only part of it is there.
  baseMap.isDown = false
  baseMap.isWithoutTiles = true
  await button(page, 'Try again').click()
  for (const name of ['OpenFreeMap', '© OpenMapTiles', 'OpenStreetMap']) {
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible()
  }
  await expect(missing(page)).toBeVisible()

  baseMap.isWithoutTiles = false
  await page.evaluate("window.dispatchEvent(new Event('online'))")
  await expect(missing(page)).toHaveCount(0)
  await expect.poll(() => baseMap.answered.some((path) => path.endsWith('.pbf'))).toBe(true)
  await expect(pin(page, 'Alfama')).toBeVisible()
})

test('pins and stop names are there without a network', async ({ browser, server }, testInfo) => {
  const board = await HostedBoard.start(server, testInfo.outputPath('board'))
  const context = await browser.newContext({ baseURL: board.url })
  const baseMap = await BaseMap.of(context)
  const email = newEmail()
  await signIn(context, { ...server, url: board.url }, await server.createUser(email))
  const page = await context.newPage()
  await page.goto(`/trips/${await createTrip(page)}`)
  await page.evaluate('navigator.serviceWorker.ready.then(() => {})')
  await openMap(page)
  await dropPin(page, 'Jerónimos Monastery')
  await openPlan(page)
  await addIdea(page, 'Day trip')
  await expect(connection(page)).toHaveText('Online')

  baseMap.isDown = true
  await board.stop()
  await page.reload()
  await openMap(page)
  await expect(missing(page)).toBeVisible()
  await expect(pin(page, 'Jerónimos Monastery')).toBeVisible()
  await expect(pin(page, 'Jerónimos Monastery')).toContainText('Jerónimos Monastery')
  await expect(onMap(page)).toHaveText([/^Jerónimos Monastery/])
  await expect(notOnMap(page)).toHaveText([/^Day trip/])

  // Without a base map there is still a place to drop a pin.
  await dropPin(page, 'LX Factory', { x: 90, y: 0 })
  await pin(page, 'LX Factory').click()
  await expect(editor(page)).toContainText('LX Factory')
})

test('a browser that cannot draw a map still lists the stops', async ({ browser, server }) => {
  const { page: ada, tripId } = await openOwnMap(browser, server)
  await dropPin(ada, 'Sintra')
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  await server.addMember(tripId, graceEmail, 'editor')
  await BaseMap.of(grace.context())
  await grace.addInitScript('HTMLCanvasElement.prototype.getContext = () => null')
  await grace.goto(`/trips/${tripId}`)
  await addIdea(grace, 'Alfama')
  await openMap(grace)
  await expect(grace.getByText('The map cannot be shown in this browser')).toBeVisible()
  await expect(notOnMap(grace)).toHaveText([/^Alfama/])
  await expect(button(grace, 'Add a stop on the map')).toBeDisabled()
  await expect(button(grace, 'Place Alfama on the map')).toBeDisabled()

  await button(grace, 'Sintra').click()
  await expect(editor(grace).getByRole('button', { name: 'Move pin' })).toBeDisabled()
  await editor(grace).getByRole('button', { name: 'Remove location' }).click()
  await expect(pin(ada, 'Sintra')).toHaveCount(0)
})

test('nothing is asked from the tile server before the map is opened', async ({
  browser,
  server,
}) => {
  const page = await openBrowser(browser, server, newEmail())
  const baseMap = await BaseMap.of(page.context())
  await page.goto(`/trips/${await createTrip(page)}`)
  await expect(connection(page)).toHaveText('Online')
  await page.waitForLoadState('networkidle')
  expect(baseMap.answered).toEqual([])
  await openMap(page)
  await expect.poll(() => baseMap.answered).toContain('/styles/liberty')
})

test('the address of the base map is a setting of the build', async ({
  browser,
  server,
}, testInfo) => {
  const address = 'https://tiles.example.com'
  const directory = testInfo.outputPath('built')
  const build = spawn('pnpm', ['exec', 'vite', 'build', '--outDir', directory], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, WAYPOINT_MAP_STYLE_URL: `${address}/styles/own` },
    stdio: 'ignore',
  })
  expect((await once(build, 'exit'))[0]).toBe(0)
  const board = await HostedBoard.start(server, testInfo.outputPath('board'), directory)
  const context = await browser.newContext({ baseURL: board.url })
  const baseMap = await BaseMap.of(context, address)
  await signIn(context, { ...server, url: board.url }, await server.createUser(newEmail()))
  const page = await context.newPage()
  await page.goto(`/trips/${await createTrip(page)}`)
  await openMap(page)
  await expect.poll(() => baseMap.answered).toContain('/styles/own')
  await expect.poll(() => baseMap.answered.some((path) => path.endsWith('.pbf'))).toBe(true)
  await expect(missing(page)).toHaveCount(0)
  await board.stop()
})
