import type { Page } from '@playwright/test'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  connection,
  createTrip,
  deleteStop,
  editor,
  handle,
  moveStop,
  newEmail,
  openBrowser,
  openStop,
  save,
  signIn,
  stopsInIdeas,
  stopsOn,
} from './trips.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const HOURS = 6
const MINUTES_BETWEEN_STOPS = 5
const DAYS = [1, 2, 3]
const INTERRUPTED_SYNC_AT = 60
const MINUTES_BETWEEN_RELOADS = 90
const MINUTES_BETWEEN_MOVES = 25

type Edit = (page: Page) => Promise<void>

/** What each member does to the stops that both have, by minute. Later than the interrupted sync. */
const EDITS: Record<string, Record<number, Edit>> = {
  Ada: {
    100: (page) => moveStop(page, 'Moved by both', 'ArrowRight'),
    120: (page) => edit(page, 'Edited by both', 'Notes', 'Buy tickets'),
    140: (page) => deleteStop(page, 'Deleted by one'),
    170: (page) => moveStop(page, 'Deleted and restored', 'ArrowRight'),
  },
  Grace: {
    120: (page) => edit(page, 'Edited by both', 'Time', '09:30'),
    160: (page) => moveStop(page, 'Moved by both', 'ArrowRight', 'ArrowRight'),
    200: (page) => edit(page, 'Deleted by one', 'Name', 'Renamed too late'),
    220: async (page) => {
      await deleteStop(page, 'Deleted and restored')
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect(handle(page, 'Deleted and restored')).toBeVisible()
    },
  },
}

async function edit(page: Page, name: string, label: string, value: string) {
  await openStop(page, name)
  await page.getByLabel(label).fill(value)
  await save(page)
  await expect(editor(page)).toHaveCount(0)
}

/** The stops in Ideas and on each day. */
const readBoard = (page: Page) =>
  Promise.all(
    [stopsInIdeas(page), ...DAYS.map((number) => stopsOn(page, number))].map((stops) =>
      stops.allTextContents(),
    ),
  )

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
  for (const { page } of members) {
    await page.clock.setFixedTime(startMs)
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  const shared = ['Moved by both', 'Edited by both', 'Deleted by one', 'Deleted and restored']
  for (const name of shared) await addStop(ada, 1, name)
  await expect(stopsOn(grace, 1)).toHaveText(shared)
  await expect(connection(ada)).toHaveText('Online')
  for (const { link } of members) await link.cut()

  const added: string[] = []
  for (let minute = MINUTES_BETWEEN_STOPS; minute <= HOURS * 60; minute += MINUTES_BETWEEN_STOPS) {
    await Promise.all(
      members.map(async ({ name, page, link }, index) => {
        await page.clock.setFixedTime(startMs + minute * MINUTE_MS)
        const stop = `${name} at minute ${minute}`
        await addStop(page, DAYS[(minute / MINUTES_BETWEEN_STOPS + index) % DAYS.length] ?? 1, stop)
        added.push(stop)
        await expect(page.getByText(stop, { exact: true })).toBeVisible()
        if (minute % MINUTES_BETWEEN_MOVES === 0) await moveStop(page, stop, 'ArrowUp', 'ArrowLeft')
        await EDITS[name]?.[minute]?.(page)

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
  for (const { page } of members) await expect(connection(page)).toHaveText('Online')

  const expected = [...added, ...shared.filter((name) => name !== 'Deleted by one')]
  await expect.poll(async () => (await readBoard(ada)).flat().length).toBe(expected.length)
  for (const name of expected) await expect(handle(ada, name)).toHaveCount(1)
  await expect(handle(ada, 'Renamed too late')).toHaveCount(0)
  // The later move wins, and changes to different fields both stay.
  await expect(stopsOn(ada, 3).filter({ hasText: 'Moved by both' })).toHaveCount(1)
  const edited = ada.getByRole('listitem').filter({ hasText: 'Edited by both' })
  await expect(edited).toContainText('09:30')
  await expect(edited).toContainText('Buy tickets')

  const merged = await readBoard(ada)
  await expect.poll(() => readBoard(grace)).toEqual(merged)
  const newcomer = await browser.newContext({ baseURL: server.url })
  await signIn(newcomer, server, await server.createUser(graceEmail))
  const fresh = await newcomer.newPage()
  await fresh.goto(`/trips/${tripId}`)
  await expect.poll(() => readBoard(fresh)).toEqual(merged)

  // Also those that the board no longer shows, such as the move that lost.
  const stored = new Set(await server.storedOperations(tripId))
  for (const { link } of members) {
    const acknowledged = new Set(link.acknowledged())
    expect(acknowledged).toEqual(new Set(link.sent()))
    expect([...acknowledged].filter((id) => !stored.has(id))).toEqual([])
    const times = link.sentTimes()
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan((HOURS - 1) * HOUR_MS)
  }
})
