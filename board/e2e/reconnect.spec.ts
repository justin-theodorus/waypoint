import type { Browser, Page } from '@playwright/test'
import { type RunningServer, startServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { addStop, connection, createTrip, newEmail, openBrowser, setClock } from './trips.ts'

const BOARDS = 20
const WINDOW_MS = 250
const RECONNECT_TIMEOUT_MS = 30_000
const TEST_TIMEOUT_MS = 90_000
const SETTLE_MS = 300
const DAY_MS = 24 * 60 * 60 * 1_000

test('the board waits longer after each failed attempt, until the network is back', async ({
  browser,
  server,
}) => {
  const { page, link } = await openWithStoppedClock(browser, server)

  await link.cut()
  await expect(connection(page)).toHaveText('Offline')
  for (const seconds of [2, 4, 8, 16, 30, 30]) await expectAttemptAfter(seconds, page, link)

  // The clock stands still, so no wait is over.
  link.restore()
  await expect(connection(page)).toHaveText('Online')
})

test('the board also waits longer when its connections do not last', async ({
  browser,
  server,
}) => {
  const { page, link } = await openWithStoppedClock(browser, server)

  for (const [lastedMs, seconds] of [
    [60_000, 2],
    [1_000, 4],
    [1_000, 8],
    [60_000, 2],
  ] as const) {
    await page.clock.runFor(lastedMs)
    await link.drop()
    await expect(connection(page)).toHaveText('Offline')
    await expectAttemptAfter(seconds, page, link)
    await expect(connection(page)).toHaveText('Online')
  }
})

test('a clock that is set makes the board wait only a moment, also after failures', async ({
  browser,
  server,
}) => {
  const { page, link } = await openWithStoppedClock(browser, server)
  await page.clock.runFor(60_000)
  for (const seconds of [2, 4, 8]) {
    await link.drop()
    await expect(connection(page)).toHaveText('Offline')
    await expectAttemptAfter(seconds, page, link)
    await expect(connection(page)).toHaveText('Online')
  }

  await setClock(page, DAY_MS)
  await addStop(page, 1, 'Alfama')
  await expect(connection(page)).toHaveText('Offline')
  await expectAttemptAfter(1, page, link)
  await expect(connection(page)).toHaveText('Online')
  await expect.poll(() => link.acknowledged().length).toBeGreaterThan(0)

  // The day does not count as time that the connection lasted, so the failures still do.
  await link.drop()
  await expect(connection(page)).toHaveText('Offline')
  await expectAttemptAfter(16, page, link)
})

for (const { end, message, make } of [
  {
    end: 'the trip is deleted',
    message: 'This trip does not exist, or you are not a member of it.',
    make: async (page: Page, tripId: string) => {
      const response = await page.request.delete(`/api/trips/${tripId}`)
      expect(response.ok()).toBe(true)
    },
  },
  {
    end: 'the session has expired',
    message: 'Your sign-in has expired',
    make: async (page: Page, _tripId: string, link: SyncLink) => {
      await page.context().clearCookies()
      await link.cut()
      link.restore()
    },
  },
]) {
  test(`the board stops trying to connect once ${end}`, async ({ browser, server }) => {
    const { page, link, tripId } = await openWithStoppedClock(browser, server)

    await make(page, tripId, link)
    await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible()
    await page.waitForTimeout(SETTLE_MS)
    const { attempts } = link
    await page.clock.runFor(60_000)
    link.restore()

    await page.waitForTimeout(SETTLE_MS)
    expect(link.attempts).toBe(attempts)
  })
}

test('the boards of a restarted server do not all come back at once', async ({
  browser,
  server,
}) => {
  test.setTimeout(TEST_TIMEOUT_MS)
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
  test.setTimeout(TEST_TIMEOUT_MS)
  const server = await startServer({ WAYPOINT_CONNECTIONS_PER_SECOND: '1' })
  try {
    const ada = await openBrowser(browser, server, newEmail())
    let turnedAway = 0
    ada.on('websocket', (socket) => socket.once('socketerror', () => (turnedAway += 1)))

    await openBoards(ada, 5)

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
  const tripId = await createTrip(page)
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  await page.clock.pauseAt(Date.now() + 60_000)
  return { page, link, tripId }
}

/** Check that the board tries to connect after this many seconds, and not a second earlier. */
async function expectAttemptAfter(seconds: number, page: Page, link: SyncLink): Promise<void> {
  // Time for the board to hear that its last attempt failed.
  await page.waitForTimeout(SETTLE_MS)
  const { attempts } = link
  await page.clock.runFor((seconds - 1) * 1_000)
  await page.waitForTimeout(SETTLE_MS)
  expect(link.attempts).toBe(attempts)
  await page.clock.runFor(1_000)
  await expect.poll(() => link.attempts).toBe(attempts + 1)
}
