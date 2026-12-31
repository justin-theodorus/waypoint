import type { Browser, Page } from '@playwright/test'
import { type RunningServer, startServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { connection, createTrip, newEmail, openBrowser } from './trips.ts'

const BOARDS = 20
const WINDOW_MS = 250
const RECONNECT_TIMEOUT_MS = 30_000

test('the board waits longer after each failed attempt, until the network is back', async ({
  browser,
  server,
}) => {
  const { page, link } = await openWithStoppedClock(browser, server)

  await link.cut()
  await expect(connection(page)).toHaveText('Offline')
  const waits: number[] = []
  while (waits.length < 6) waits.push(await secondsUntilAttempt(page, link))
  expect(waits).toEqual([2, 4, 8, 16, 30, 30])

  // The clock stands still, so no wait is over.
  link.restore()
  await expect(connection(page)).toHaveText('Online')
})

test('the board also waits longer when its connections do not last', async ({
  browser,
  server,
}) => {
  const { page, link } = await openWithStoppedClock(browser, server)

  const waits: number[] = []
  for (const lastedMs of [60_000, 1_000, 1_000, 60_000]) {
    await page.clock.runFor(lastedMs)
    await link.drop()
    await expect(connection(page)).toHaveText('Offline')
    waits.push(await secondsUntilAttempt(page, link))
    await expect(connection(page)).toHaveText('Online')
  }

  expect(waits).toEqual([2, 4, 8, 2])
})

test('the boards of a restarted server come back one by one', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  await openBoards(ada, BOARDS)
  const reconnects: number[] = []
  ada.on('websocket', (socket) => {
    socket.once('framereceived', () => reconnects.push(Date.now()))
  })

  await server.restart()

  await expect.poll(() => reconnects.length, { timeout: RECONNECT_TIMEOUT_MS }).toBe(BOARDS)
  await expectAllOnline(ada, BOARDS)
  const busiest = Math.max(
    ...reconnects.map(
      (start) => reconnects.filter((time) => time >= start && time < start + WINDOW_MS).length,
    ),
  )
  const spanMs = Math.max(...reconnects) - Math.min(...reconnects)
  console.log(
    `${BOARDS} boards came back within ${spanMs} ms, at most ${busiest} in ${WINDOW_MS} ms`,
  )
  expect(busiest).toBeLessThanOrEqual(BOARDS / 2)
})

test('boards that a busy server turns away come back later', async ({ browser }) => {
  const server = await startServer({ WAYPOINT_CONNECTIONS_PER_SECOND: '2' })
  try {
    const ada = await openBrowser(browser, server, newEmail())
    let turnedAway = 0
    ada.on('websocket', (socket) => socket.once('socketerror', () => (turnedAway += 1)))

    await openBoards(ada, 6)

    expect(turnedAway).toBeGreaterThan(0)
  } finally {
    await server.stop()
  }
})

/** Open this many trips at once, each with a connection of its own, in the frames of one page. */
async function openBoards(page: Page, count: number): Promise<void> {
  // Otherwise every frame would also save a copy of all the other trips.
  await page.route('**/api/trips', (route) => route.fulfill({ json: [] }))
  const tripIds = await Promise.all(Array.from({ length: count }, () => createTrip(page)))
  // A page of the same site that is not the board.
  await page.goto('/api/me')
  await page.setContent(tripIds.map((id) => `<iframe src="/trips/${id}"></iframe>`).join(''))
  await expectAllOnline(page, count)
}

async function expectAllOnline(page: Page, count: number): Promise<void> {
  const boards = page.frames().filter((frame) => frame !== page.mainFrame())
  expect(boards).toHaveLength(count)
  for (const board of boards) {
    const status = board.getByRole('status', { name: 'Connection' })
    await expect(status).toHaveText('Online', { timeout: RECONNECT_TIMEOUT_MS })
  }
}

/** A board that is online, whose waits are as long as they can be and pass only in tests. */
async function openWithStoppedClock(browser: Browser, server: RunningServer) {
  const page = await openBrowser(browser, server, newEmail())
  const link = await SyncLink.of(page.context())
  await page.addInitScript(() => (Math.random = () => 0.999_999))
  await page.clock.install()
  await page.goto(`/trips/${await createTrip(page)}`)
  await expect(connection(page)).toHaveText('Online')
  await page.clock.pauseAt(Date.now() + 60_000)
  return { page, link }
}

/** Let time pass until the board tries to connect, and return how much it was. */
async function secondsUntilAttempt(page: Page, link: SyncLink): Promise<number> {
  const { attempts } = link
  let seconds = 0
  while (link.attempts === attempts) {
    await page.clock.runFor(1_000)
    seconds += 1
    // Time for an attempt to reach the link, and to fail there.
    await page.waitForTimeout(20)
  }
  return seconds
}
