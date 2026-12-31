import type { Page } from '@playwright/test'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { addStop, connection, createTrip, newEmail, openBrowser, signIn, stopsOn } from './trips.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const HOURS = 6
const MINUTES_BETWEEN_STOPS = 5
const DAYS = [1, 2, 3]
const INTERRUPTED_SYNC_AT = 60
const MINUTES_BETWEEN_RELOADS = 90

const readBoard = (page: Page) =>
  Promise.all(DAYS.map((number) => stopsOn(page, number).allTextContents()))

test('two members who edit offline for hours end with the same trip', async ({
  browser,
  server,
}) => {
  test.slow()
  const graceEmail = newEmail()
  const ada = await openBrowser(browser, server, newEmail())
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  // The hours are in the past, because the server refuses operations from the future.
  await server.backdateTrip(tripId, (HOURS + 1) * HOUR_MS)
  const startMs = Date.now() - HOURS * HOUR_MS
  const members = [
    { name: 'Ada', page: ada, link: await SyncLink.of(ada.context()) },
    { name: 'Grace', page: grace, link: await SyncLink.of(grace.context()) },
  ]
  for (const { page, link } of members) {
    await page.clock.setFixedTime(startMs)
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
    await link.cut()
  }

  const added: string[] = []
  for (let minute = MINUTES_BETWEEN_STOPS; minute <= HOURS * 60; minute += MINUTES_BETWEEN_STOPS) {
    await Promise.all(
      members.map(async ({ name, page, link }, index) => {
        await page.clock.setFixedTime(startMs + minute * MINUTE_MS)
        const stop = `${name} at minute ${minute}`
        await addStop(page, DAYS[(minute / MINUTES_BETWEEN_STOPS + index) % DAYS.length] ?? 1, stop)
        added.push(stop)
        await expect(page.getByText(stop, { exact: true })).toBeVisible()

        if (minute === INTERRUPTED_SYNC_AT) {
          // A moment of network, too short to hear that anything was stored.
          link.losesAcks = true
          link.restore()
          await expect.poll(link.acknowledged).not.toHaveLength(0)
          await link.cut()
          link.losesAcks = false
        }
        if (minute % MINUTES_BETWEEN_RELOADS === 0) await page.reload()
      }),
    )
  }
  for (const { link } of members) link.restore()

  for (const { page, link } of members) {
    await expect(connection(page)).toHaveText('Online')
    // A stop and its name are an operation each, so the board shows whether any is lost.
    expect(new Set(link.acknowledged())).toEqual(new Set(link.sent()))
    expect(new Set(link.sent()).size).toBe(added.length)
    const times = link.sentTimes()
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan((HOURS - 1) * HOUR_MS)
  }
  await expect.poll(async () => (await readBoard(ada)).flat().toSorted()).toEqual(added.toSorted())
  const merged = await readBoard(ada)
  await expect.poll(() => readBoard(grace)).toEqual(merged)

  const newcomer = await browser.newContext({ baseURL: server.url })
  await signIn(newcomer, server, await server.createUser(graceEmail))
  const fresh = await newcomer.newPage()
  await fresh.goto(`/trips/${tripId}`)
  await expect.poll(() => readBoard(fresh)).toEqual(merged)
})
