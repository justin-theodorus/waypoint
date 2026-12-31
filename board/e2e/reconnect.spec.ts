import type { Page } from '@playwright/test'
import { startServer } from './server.ts'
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
  const ada = await openBrowser(browser, server, newEmail())
  const link = await SyncLink.of(ada.context())
  // Every wait is as long as it can be.
  await ada.addInitScript(() => (Math.random = () => 0.999_999))
  await ada.clock.install()
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await expect(connection(ada)).toHaveText('Online')
  await ada.clock.pauseAt(Date.now() + 60_000)

  await link.cut()
  await expect(connection(ada)).toHaveText('Offline')
  const waits: number[] = []
  let waited = 0
  while (waits.length < 6) {
    const { attempts } = link
    await ada.clock.runFor(1_000)
    waited += 1
    // Time for the attempt to reach the link and fail.
    await ada.waitForTimeout(20)
    if (link.attempts > attempts) {
      waits.push(waited)
      waited = 0
    }
  }
  expect(waits).toEqual([2, 4, 8, 16, 30, 30])

  // The clock stands still, so no wait is over.
  link.restore()
  await expect(connection(ada)).toHaveText('Online')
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
