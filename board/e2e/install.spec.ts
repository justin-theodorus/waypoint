import { type BrowserContext, chromium } from '@playwright/test'
import { HostedBoard } from './hosted-board.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  connection,
  createTrip,
  day,
  newEmail,
  savedTripCount,
  signIn,
  stopsOn,
} from './trips.ts'

const WAIT_FOR_SERVICE_WORKER = `navigator.serviceWorker.ready.then(() => true)`

test('Chrome and Safari find what they need to install the app', async ({ server }, testInfo) => {
  // Chrome installs nothing from the kind of private window that other tests use.
  const context = await chromium.launchPersistentContext(testInfo.outputPath('profile'))
  try {
    const page = await context.newPage()
    await page.goto(server.url)
    const devtools = await context.newCDPSession(page)

    const { errors, data = '{}' } = await devtools.send('Page.getAppManifest')
    expect(errors).toEqual([])
    const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors')
    expect(installabilityErrors).toEqual([])

    // Safari takes the icon from the page, and opens a window of its own only if told to.
    expect(JSON.parse(data)).toMatchObject({ name: 'Waypoint', display: 'standalone' })
    const icon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
    const response = await page.request.get(new URL(icon ?? '', server.url).href)
    expect(response.headers()['content-type']).toBe('image/png')
  } finally {
    await context.close()
  }
})

test('the app opens without a network after the browser was closed', async ({
  playwright,
  browserName,
  server,
}, testInfo) => {
  const board = await HostedBoard.start(server, testInfo.outputPath('board'))
  const launch = (offline: boolean) =>
    playwright[browserName].launchPersistentContext(testInfo.outputPath('profile'), {
      baseURL: board.url,
      offline,
    })
  let context = await launch(false)
  try {
    await signIn(context, server, await server.createUser(newEmail()))
    let page = await context.newPage()
    const lisbonId = await createTrip(page, 'Lisbon')
    const portoId = await createTrip(page, 'Porto')
    // Not the list, because people also come with a link to one trip.
    await page.goto(`/trips/${lisbonId}`)
    await expect(connection(page)).toHaveText('Online')
    await page.evaluate(WAIT_FOR_SERVICE_WORKER)
    await expect.poll(() => savedTripCount(page)).toBe(2)
    await context.close()
    await board.stop()

    context = await launch(true)
    page = await context.newPage()
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Lisbon' })).toBeVisible()
    // Nobody has opened this trip in this browser.
    await page.getByRole('link', { name: 'Porto' }).click()
    await expect(connection(page)).toHaveText('Offline')
    await addStop(page, 1, 'Ribeira')
    await expect(stopsOn(page, 1)).toHaveText(['Ribeira'])
    await context.close()

    context = await launch(true)
    page = await context.newPage()
    await page.goto(`/trips/${portoId}`)
    await expect(stopsOn(page, 1)).toHaveText(['Ribeira'])
    await board.start()
    await context.setOffline(false)
    await expect(connection(page)).toHaveText('Online')
  } finally {
    await context.close()
    await board.stop()
  }
})

test('a new version is picked up without losing pending changes', async ({
  browser,
  server,
}, testInfo) => {
  const board = await HostedBoard.start(server, testInfo.outputPath('board'))
  let context: BrowserContext | undefined
  try {
    context = await browser.newContext({ baseURL: board.url })
    await signIn(context, server, await server.createUser(newEmail()))
    const link = await SyncLink.of(context)
    const page = await context.newPage()
    const tripId = await createTrip(page)
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
    const otherTab = await context.newPage()
    await otherTab.goto('/')
    await expect(otherTab.getByRole('link', { name: 'Lisbon' })).toBeVisible()
    await otherTab.evaluate(WAIT_FOR_SERVICE_WORKER)
    await link.cut()
    await addStop(page, 1, 'Alfama')
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])

    await board.release('Version 2')
    // As when the network comes back, because no page is loaded.
    await page.evaluate(`window.dispatchEvent(new Event('online'))`)
    const notice = page.getByRole('alert').filter({ hasText: 'A new version of Waypoint' })
    await expect(notice).toBeVisible()
    expect(await page.title()).toBe('Waypoint')
    await notice.getByRole('button', { name: 'Update' }).click()

    await expect(page).toHaveTitle('Version 2')
    await expect(otherTab).toHaveTitle('Version 2')
    await expect(notice).toHaveCount(0)
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
    expect(link.acknowledged()).toEqual([])
    link.restore()
    await expect(connection(page)).toHaveText('Online')
    // The stop and its name.
    expect(new Set(link.acknowledged()).size).toBe(2)
  } finally {
    await context?.close()
    await board.stop()
  }
})

test('a tab that was loading while the app was installed gets a new version too', async ({
  browser,
  server,
}, testInfo) => {
  const board = await HostedBoard.start(server, testInfo.outputPath('board'))
  let context: BrowserContext | undefined
  try {
    context = await browser.newContext({ baseURL: board.url })
    const page = await context.newPage()
    const otherTab = await context.newPage()
    // The service worker takes over the pages that are open, and this one is not yet.
    await otherTab.route('/', async (route) => {
      const response = await route.fetch()
      await page.goto('/')
      await page.evaluate('window.isFirstLoad = true')
      await page.waitForFunction('navigator.serviceWorker.controller')
      await route.fulfill({ response })
    })
    await otherTab.goto('/')
    await otherTab.evaluate(WAIT_FOR_SERVICE_WORKER)
    expect(await otherTab.evaluate('navigator.serviceWorker.controller')).toBeNull()
    await otherTab.unroute('/')

    await board.release('Version 2')
    await page.evaluate(`window.dispatchEvent(new Event('online'))`)
    const update = page.getByRole('button', { name: 'Update' })
    await expect(update).toBeVisible()
    // The first version has not loaded it again.
    expect(await page.evaluate('window.isFirstLoad')).toBe(true)
    await update.click()

    for (const tab of [page, otherTab]) await expect(tab).toHaveTitle('Version 2')
  } finally {
    await context?.close()
    await board.stop()
  }
})

test('an old tab says so when a newer version has changed the database', async ({
  page,
  server,
}) => {
  await signIn(page.context(), server, await server.createUser(newEmail()))
  await page.goto(`/trips/${await createTrip(page)}`)
  await expect(day(page, 1)).toBeVisible()
  await expect(connection(page)).toHaveText('Online')
  await page.evaluate(`new Promise((resolve, reject) => {
    const opening = indexedDB.open('waypoint', 1_000)
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      opening.result.close()
      resolve()
    }
  })`)

  await addStop(page, 1, 'Alfama')

  await expect(page.getByRole('alert').filter({ hasText: 'A newer version' })).toBeVisible()
})
