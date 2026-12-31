import type { Browser, Page } from '@playwright/test'
import { countOperations } from './saved-copy.ts'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  changeRole,
  connection,
  createTrip,
  expectGapless,
  newEmail,
  openBrowser,
  openLoneTab,
  stopsOn,
} from './trips.ts'

// Together enough for the browser to compact its copy, and each too few for a snapshot from the
// server.
const RENAMES = 300
/** Fewer than were made, and more than what stays: the last one of each replica and new ones. */
const FEW = 20

async function openTrip(browser: Browser, server: RunningServer) {
  const email = newEmail()
  const page = await openBrowser(browser, server, email)
  const tripId = await createTrip(page)
  const link = await SyncLink.of(page.context())
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  return { page, tripId, link, email }
}

/** Have so much happen on the trip, while this page is online, that its copy is compacted. */
async function makeHistory(server: RunningServer, page: Page, tripId: string, email: string) {
  const before = await stopsOn(page, 1).count()
  for (const [index, name] of ['Belém Tower', 'Alfama'].entries()) {
    await server.addHistory(tripId, email, name, RENAMES)
    await expect(stopsOn(page, 1)).toHaveCount(before + index + 1)
    await expect(stopsOn(page, 1).filter({ hasText: name })).toHaveCount(1)
  }
}

test('the copy of a replica that is always up to date stays small', async ({ browser, server }) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  await addStop(page, 2, 'Own')
  await makeHistory(server, page, tripId, email)

  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(FEW)
  expect(link.snapshotCount()).toBe(0)

  await link.cut()
  await page.reload()
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await expect(stopsOn(page, 2)).toHaveText(['Own'])
  await addStop(page, 2, 'Offline')
  await expect(stopsOn(page, 2)).toHaveText(['Own', 'Offline'])
  link.restore()
  await expect(connection(page)).toHaveText('Online')
  // The next time it has everything already.
  expect(link.snapshotCount()).toBe(0)
  await expectGapless(server, tripId, link.sent())
})

test('a snapshot from the server replaces the operations that it covers', async ({
  browser,
  server,
}) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  await server.addHistory(tripId, email, 'Belém Tower', RENAMES)
  await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])
  expect(await countOperations(page, tripId, 'operations')).toBeGreaterThan(RENAMES)
  await link.cut()
  await addStop(page, 2, 'Pending')
  await expect(stopsOn(page, 2)).toHaveText(['Pending'])
  await server.addLongHistory(tripId, email, 'Alfama')
  link.restore()

  await expect(connection(page)).toHaveText('Online')
  expect(link.snapshotCount()).toBe(1)
  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(FEW)
  await page.reload()
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await expect(stopsOn(page, 2)).toHaveText(['Pending'])
  await expectGapless(server, tripId, link.sent())
})

test('the copy of a trip that is not open stays small', async ({ browser, server }) => {
  const email = newEmail()
  const page = await openBrowser(browser, server, email)
  const tripId = await createTrip(page)
  await server.addHistory(tripId, email, 'Belém Tower', 2 * RENAMES)
  await page.goto('/')

  await expect(page.getByRole('link', { name: 'Lisbon with friends' })).toBeVisible()
  await expect
    .poll(async () => {
      const count = await countOperations(page, tripId, 'operations')
      return count > 0 && count < FEW
    })
    .toBe(true)
  await page.context().setOffline(true)
  await page.getByRole('link', { name: 'Lisbon with friends' }).click()
  await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])
})

test('pending operations of another tab survive it, and none of its IDs is used again', async ({
  browser,
  server,
}) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  await addStop(page, 2, 'Before')
  const { lone, goOnline } = await openLoneTab(page, tripId)
  await addStop(lone, 3, 'Pending in the other tab')
  await expect(stopsOn(lone, 3)).toHaveCount(1)

  await makeHistory(server, page, tripId, email)
  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(FEW)
  // Nobody has told this tab of it, so it is not sent yet.
  await expect(stopsOn(page, 3)).toHaveCount(0)
  expect(await countOperations(page, tripId, 'pending')).toBe(2)

  await addStop(page, 2, 'After')
  await expect(stopsOn(page, 2)).toHaveText(['Before', 'After'])
  await expect(stopsOn(page, 3)).toHaveText(['Pending in the other tab'])
  await expect(connection(page)).toHaveText('Online')
  // This one still has the copy from before all of that.
  await expect(stopsOn(lone, 1)).toHaveCount(0)
  await addStop(lone, 3, 'Old copy')
  await expect(stopsOn(lone, 3)).toHaveText(['Pending in the other tab', 'Old copy'])
  await expect(stopsOn(lone, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await goOnline()

  await expect(connection(lone)).toHaveText('Online')
  await expect(stopsOn(page, 3)).toHaveText(['Pending in the other tab', 'Old copy'])
  await expectGapless(server, tripId, link.sent())
  expect(await countOperations(page, tripId, 'pending')).toBe(0)
})

test('what is rejected after it does not stay on the trip', async ({ browser, server }) => {
  const { page: owner, tripId, email: ownerEmail } = await openTrip(browser, server)
  const email = newEmail()
  const page = await openBrowser(browser, server, email)
  await server.addMember(tripId, email, 'editor')
  const link = await SyncLink.of(page.context())
  await page.goto(`/trips/${tripId}`)
  await addStop(page, 2, 'Allowed')
  await expect(connection(page)).toHaveText('Online')
  const { lone } = await openLoneTab(page, tripId)
  await addStop(lone, 3, 'Not allowed')
  await expect(stopsOn(lone, 3)).toHaveText(['Not allowed'])
  await lone.close()
  await makeHistory(server, page, tripId, ownerEmail)
  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(FEW)
  await link.cut()

  await changeRole(owner, tripId, email, 'viewer')
  link.restore()
  await page.reload()

  await expect(page.getByRole('alert').filter({ hasText: 'not accepted' })).toBeVisible()
  await expect(connection(page)).toHaveText('Online')
  await link.cut()
  await page.reload()
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await expect(stopsOn(page, 2)).toHaveText(['Allowed'])
  await expect(stopsOn(page, 3)).toHaveCount(0)
})

test('a snapshot from the server may lack what the one here covers', async ({
  browser,
  server,
}) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  await server.addHistory(tripId, email, 'Belém Tower', 480)
  await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])
  link.losesNews = true
  await server.addLongHistory(tripId, email, 'Alfama')
  await addStop(page, 2, '1')
  await expect(connection(page)).toHaveText('Online')
  await server.buildSnapshot(tripId)
  // Enough of them for the copy to be compacted.
  const later = ['2', '3', '4', '5', '6', '7', '8', '9']
  for (const name of later) await addStop(page, 2, name)
  await expect(connection(page)).toHaveText('Online')
  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(FEW)
  await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])

  await link.cut()
  await page.reload()
  await expect(stopsOn(page, 2)).toHaveText(['1', ...later])
  link.losesNews = false
  link.restore()

  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await expect(connection(page)).toHaveText('Online')
  expect(link.snapshotCount()).toBe(1)
  await addStop(page, 2, 'Last')
  await expect(connection(page)).toHaveText('Online')
  await link.cut()
  await page.reload()
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await expect(stopsOn(page, 2)).toHaveText(['1', ...later, 'Last'])
  await expectGapless(server, tripId, link.sent())
})

test('a tab whose own operations were all compacted does not use their IDs again', async ({
  browser,
  server,
}) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  const { lone, goOnline } = await openLoneTab(page, tripId)
  for (const name of ['One', 'Two', 'Three']) await addStop(page, 2, name)
  await expect(connection(page)).toHaveText('Online')
  await makeHistory(server, page, tripId, email)
  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(FEW)
  await link.cut()
  await page.close()

  await expect(stopsOn(lone, 2)).toHaveCount(0)
  await addStop(lone, 2, 'Four')
  await expect(stopsOn(lone, 2)).toHaveText(['One', 'Two', 'Three', 'Four'])
  await goOnline()

  await expect(connection(lone)).toHaveText('Online')
  await expect.poll(async () => countOperations(lone, tripId, 'pending')).toBe(0)
  const replica = link.sent()[0]?.split(' ')[0]
  const stored = await server.storedOperations(tripId)
  expect(stored.filter((id) => id.startsWith(`${replica} `)).toSorted()).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => `${replica} ${seq}`),
  )
})

// Text, because these tests are not compiled for a browser.
const HEAR_NOTHING_WHEN_DEAF = `{
  const { addEventListener: listen } = BroadcastChannel.prototype
  BroadcastChannel.prototype.addEventListener = function (type, listener) {
    listen.call(this, type, (event) => window.isDeaf || listener(event))
  }
}`

test('a tab that slept through a snapshot finds it without a network', async ({
  browser,
  server,
}) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  const sleeping = await page.context().newPage()
  await sleeping.addInitScript(HEAR_NOTHING_WHEN_DEAF)
  await sleeping.goto(`/trips/${tripId}`)
  await expect(connection(sleeping)).toHaveText('Online')
  await sleeping.evaluate('window.isDeaf = true')
  await link.cut()
  await server.addLongHistory(tripId, email, 'Belém Tower')
  link.restore()
  await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])
  await expect(connection(page)).toHaveText('Online')
  await expect(stopsOn(sleeping, 1)).toHaveCount(0)

  await link.cut()
  await page.close()

  await expect(stopsOn(sleeping, 1)).toHaveText(['Belém Tower'])
})

test('tabs can change the trip while its copy is compacted', async ({ browser, server }) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  const second = await page.context().newPage()
  await second.goto(`/trips/${tripId}`)
  await expect(connection(second)).toHaveText('Online')
  const names = Array.from({ length: 12 }, (_, index) => `${index + 1}`)
  const addAll = async (tab: Page, dayNumber: number) => {
    for (const name of names) await addStop(tab, dayNumber, name)
  }

  await Promise.all([
    addAll(page, 2),
    addAll(second, 3),
    server.addHistory(tripId, email, 'Belém Tower', 2 * RENAMES),
  ])

  for (const tab of [page, second]) {
    await expect(stopsOn(tab, 1)).toHaveText(['Belém Tower'])
    for (const dayNumber of [2, 3]) await expect(stopsOn(tab, dayNumber)).toHaveText(names)
    await expect(connection(tab)).toHaveText('Online')
  }
  await expect.poll(() => countOperations(page, tripId, 'operations')).toBeLessThan(100)
  await expectGapless(server, tripId, link.sent())
  await link.cut()
  await second.close()
  await page.reload()
  for (const dayNumber of [2, 3]) await expect(stopsOn(page, dayNumber)).toHaveText(names)
})

// Text, because these tests are not compiled for a browser.
const NEVER_FINISH_COMPACTION = `{
  const { delete: remove } = IDBObjectStore.prototype
  IDBObjectStore.prototype.delete = function (key) {
    const request = remove.call(this, key)
    if (this.name !== 'operations') return request
    const keepBusy = () => (this.count().onsuccess = keepBusy)
    keepBusy()
    window.isCompacting = true
    return request
  }
}`

test('nothing is lost when the browser dies in the middle of it', async ({ browser, server }) => {
  const { page, tripId, link, email } = await openTrip(browser, server)
  await addStop(page, 2, 'Own')
  await expect(connection(page)).toHaveText('Online')
  await server.addHistory(tripId, email, 'Belém Tower', RENAMES)
  await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])
  const { lone } = await openLoneTab(page, tripId)
  await addStop(lone, 3, 'Pending')
  await expect(stopsOn(lone, 3)).toHaveText(['Pending'])
  await lone.close()

  await page.evaluate(NEVER_FINISH_COMPACTION)
  await server.addHistory(tripId, email, 'Alfama', RENAMES)
  await page.waitForFunction('window.isCompacting')
  await link.cut()
  const reopened = await page.context().newPage()
  await page.close()

  await reopened.goto(`/trips/${tripId}`)
  await expect(connection(reopened)).toHaveText('Offline')
  await expect(stopsOn(reopened, 1)).toHaveText(['Alfama', 'Belém Tower'])
  await expect(stopsOn(reopened, 2)).toHaveText(['Own'])
  await expect(stopsOn(reopened, 3)).toHaveText(['Pending'])
  expect(await countOperations(reopened, tripId, 'operations')).toBeGreaterThan(2 * RENAMES)
  link.restore()
  await expect(connection(reopened)).toHaveText('Online')
  // The next message from the server is another chance.
  await expect.poll(() => countOperations(reopened, tripId, 'operations')).toBeLessThan(FEW)
  await expectGapless(server, tripId, link.sent())
})
