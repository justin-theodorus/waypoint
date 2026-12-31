import type { Browser, Page } from '@playwright/test'
import { countOperations, savedTimestamps } from './saved-copy.ts'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  connection,
  createTrip,
  editor,
  expectGapless,
  newEmail,
  openBrowser,
  openLoneTab,
  openStop,
  save,
  stopsOn,
} from './trips.ts'

const DAY_MS = 24 * 60 * 60 * 1_000
const HOUR_MS = 60 * 60 * 1_000
const MINUTE_MS = 60 * 1_000

/** Set the clock of this page, also after it is loaded again. */
async function setClock(page: Page, leadMs: number) {
  // Text, because these tests are not compiled for a browser.
  const script = `{
    window.rightNow ??= Date.now.bind(Date)
    Date.now = () => window.rightNow() + ${leadMs}
  }`
  await page.context().addInitScript(script)
  await page.evaluate(script)
}

/** Two editors with the same trip open, and the link of the first one. */
async function openTrip(browser: Browser, server: RunningServer) {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  const link = await SyncLink.of(ada.context())
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  return { ada, grace, graceEmail, link, tripId }
}

async function rename(page: Page, from: string, to: string) {
  await openStop(page, from)
  await editor(page).getByLabel('Name').fill(to)
  await save(page)
  await expect(editor(page)).toHaveCount(0)
}

/** The server has exactly what is saved here, so nothing changed after it was stored. */
async function expectSameTimestamps(server: RunningServer, page: Page, tripId: string) {
  await expect(connection(page)).toHaveText('Online')
  expect(await savedTimestamps(page)).toEqual(await server.storedTimestamps(tripId))
}

const expectSentNow = (link: SyncLink) => {
  for (const sentMs of link.sentTimes())
    expect(Math.abs(sentMs - Date.now())).toBeLessThan(MINUTE_MS / 2)
}

for (const [speed, leadMs] of [
  ['fast', DAY_MS],
  ['slow', -DAY_MS],
] as const) {
  test(`someone whose clock is a day ${speed} edits like everyone else`, async ({
    browser,
    server,
  }) => {
    const { ada, grace, link, tripId } = await openTrip(browser, server)
    await setClock(ada, leadMs)
    await ada.reload()
    await expect(connection(ada)).toHaveText('Online')

    await addStop(ada, 1, 'Alfama')
    await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
    await rename(grace, 'Alfama', 'Belém')
    await expect(stopsOn(ada, 1)).toHaveText(['Belém'])
    await rename(ada, 'Belém', 'Sintra')

    for (const page of [ada, grace]) await expect(stopsOn(page, 1)).toHaveText(['Sintra'])
    expect(link.sentTimes()).toHaveLength(3)
    expectSentNow(link)
    await expectSameTimestamps(server, ada, tripId)
  })
}

test('changes made offline with a clock that is a day fast do not win unfairly', async ({
  browser,
  server,
}) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  link.clear()
  await setClock(ada, DAY_MS)
  await rename(ada, 'Alfama', 'By Ada, earlier')
  await addStop(ada, 2, 'First')
  await addStop(ada, 2, 'Second')
  await expect(stopsOn(ada, 2)).toHaveText(['First', 'Second'])
  await rename(ada, 'Second', 'Last')
  await rename(grace, 'Alfama', 'By Grace, later')
  await expect(connection(grace)).toHaveText('Online')
  link.restore()

  await expectSameTimestamps(server, ada, tripId)
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['By Grace, later'])
    await expect(stopsOn(page, 2)).toHaveText(['First', 'Last'])
  }
  // In the order in which they were made.
  const seqs = link.sent().map((id) => Number(id.split(' ')[1]))
  expect(seqs).toEqual(seqs.toSorted((a, b) => a - b))
  expectSentNow(link)
  await expect(ada.getByRole('alert').filter({ hasText: 'not accepted' })).toHaveCount(0)
  await ada.reload()
  await expect(stopsOn(ada, 1)).toHaveText(['By Grace, later'])
})

test('changes made offline with a clock that is a day slow are accepted as they are', async ({
  browser,
  server,
}) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  await link.cut()
  await setClock(ada, -DAY_MS)
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  const before = await savedTimestamps(ada)
  link.restore()

  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expectSameTimestamps(server, ada, tripId)
  expect(await savedTimestamps(ada)).toEqual(before)
})

test('operations that were stored without an answer keep their timestamps', async ({
  browser,
  server,
}) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  link.losesAcks = true
  await addStop(ada, 1, 'Stored')
  await expect(stopsOn(grace, 1)).toHaveText(['Stored'])
  await link.cut()
  await setClock(ada, DAY_MS)
  await addStop(ada, 1, 'Not sent yet')
  await expect(stopsOn(ada, 1)).toHaveText(['Stored', 'Not sent yet'])
  link.clear()
  link.losesAcks = false
  link.restore()

  await expect(stopsOn(grace, 1)).toHaveText(['Stored', 'Not sent yet'])
  await expectSameTimestamps(server, ada, tripId)
  // The stop and its name.
  expect(link.sent()).toHaveLength(2)
})

test('operations that are still on their way keep their timestamps', async ({
  browser,
  server,
}) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  link.holdsOperations = true
  await addStop(ada, 1, 'On its way')
  await expect.poll(link.sent).toHaveLength(2)
  await link.cut()
  await setClock(ada, DAY_MS)
  await addStop(ada, 1, 'Corrected')
  await expect(stopsOn(ada, 1)).toHaveText(['On its way', 'Corrected'])
  link.restore()
  // The server does not have the first stop yet, so both are sent.
  await expect.poll(link.sent).toHaveLength(6)
  expect(await server.storedTimestamps(tripId)).not.toEqual(await savedTimestamps(ada))

  link.releaseOperations()

  await expect(stopsOn(grace, 1)).toHaveText(['On its way', 'Corrected'])
  await expectSameTimestamps(server, ada, tripId)
  expect(link.sentDifferently()).toEqual([])
  expectSentNow(link)
})

test('a fast clock is corrected after the copy was compacted', async ({ browser, server }) => {
  const { ada, grace, graceEmail, link, tripId } = await openTrip(browser, server)
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expect(connection(ada)).toHaveText('Online')
  const { lone, goOnline } = await openLoneTab(ada, tripId)
  await setClock(lone, DAY_MS)
  await rename(lone, 'Alfama', 'By Ada, earlier')
  for (const name of ['First', 'Second']) await addStop(lone, 2, name)
  await expect(stopsOn(lone, 2)).toHaveText(['First', 'Second'])

  // Ada's first tab is online and has not heard of those that are pending.
  await server.addHistory(tripId, graceEmail, 'Belém Tower', 600)
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower', 'Alfama'])
  await expect.poll(() => countOperations(ada, tripId, 'operations')).toBeLessThan(20)
  expect(await countOperations(ada, tripId, 'pending')).toBe(5)
  expect(link.sentTimes()).toHaveLength(2)
  await link.cut()
  await ada.close()
  await rename(grace, 'Alfama', 'By Grace, later')
  await expect(connection(grace)).toHaveText('Online')
  link.restore()
  const reopened = await lone.context().newPage()
  await reopened.goto(`/trips/${tripId}`)
  await expect(connection(reopened)).toHaveText('Online')

  expect(link.sentTimes()).toHaveLength(7)
  expectSentNow(link)
  expect(await countOperations(reopened, tripId, 'pending')).toBe(0)
  // This tab still has the operations with their old timestamps.
  await addStop(lone, 2, 'Third')
  goOnline()
  await expect(connection(lone)).toHaveText('Online')
  await link.cut()
  await reopened.reload()
  for (const page of [grace, lone, reopened]) {
    await expect(stopsOn(page, 1)).toHaveText(['Belém Tower', 'By Grace, later'])
    await expect(stopsOn(page, 2)).toHaveText(['First', 'Second', 'Third'])
  }
  await expect(reopened.getByRole('alert').filter({ hasText: 'not accepted' })).toHaveCount(0)
  await expectGapless(server, tripId, link.sent())
})

test('corrected operations keep their new timestamps after a crash', async ({
  browser,
  server,
}) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  await link.cut()
  await setClock(ada, DAY_MS)
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  link.holdsOperations = true
  link.restore()
  await expect.poll(link.sent).toHaveLength(2)

  // Another clock would give them other timestamps.
  await setClock(ada, 2 * DAY_MS)
  await ada.reload()
  await expect.poll(link.sent).toHaveLength(4)
  link.releaseOperations()

  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expectSameTimestamps(server, ada, tripId)
  expect(link.sentDifferently()).toEqual([])
})

test('every tab uses the corrected timestamps', async ({ browser, server }) => {
  const { ada: first, grace, link, tripId } = await openTrip(browser, server)
  const second = await first.context().newPage()
  await second.goto(`/trips/${tripId}`)
  await expect(connection(second)).toHaveText('Online')
  await link.cut()
  await expect(connection(second)).toHaveText('Offline')
  await setClock(first, DAY_MS)
  await setClock(second, DAY_MS)
  await addStop(first, 1, 'First tab')
  await expect(stopsOn(second, 1)).toHaveText(['First tab'])
  await addStop(second, 1, 'Second tab')
  await expect(stopsOn(first, 1)).toHaveText(['First tab', 'Second tab'])
  link.restore()

  for (const page of [first, second]) await expect(connection(page)).toHaveText('Online')
  await rename(second, 'First tab', 'Renamed')
  for (const page of [first, second, grace])
    await expect(stopsOn(page, 1)).toHaveText(['Renamed', 'Second tab'])
  await expectSameTimestamps(server, second, tripId)
  expectSentNow(link)
  // The second tab goes on with them, also when the first one is gone.
  await first.close()
  await rename(second, 'Second tab', 'Also renamed')
  await expect(stopsOn(grace, 1)).toHaveText(['Renamed', 'Also renamed'])
  await expectSameTimestamps(server, second, tripId)
})

test('changes to a trip that is not open are corrected too', async ({ browser, server }) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  await link.cut()
  await setClock(ada, DAY_MS)
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await ada.getByRole('link', { name: 'Your trips' }).click()
  link.clear()
  link.restore()

  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  expectSentNow(link)
  expect(await savedTimestamps(ada)).toMatchObject(await server.storedTimestamps(tripId))
})

test('a clock that is set while online does not lose any change', async ({ browser, server }) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)

  await setClock(ada, DAY_MS)
  await addStop(ada, 1, 'Alfama')

  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expectSameTimestamps(server, ada, tripId)
  expectSentNow(link)
})

for (const [change, leadMs] of [
  ['put right', 0],
  ['set even further ahead', DAY_MS + 2 * HOUR_MS],
] as const) {
  test(`a fast clock that is ${change} offline is not corrected twice`, async ({
    browser,
    server,
  }) => {
    const { ada, grace, link, tripId } = await openTrip(browser, server)
    await setClock(ada, DAY_MS)
    await ada.reload()
    await expect(connection(ada)).toHaveText('Online')
    for (const name of ['Alfama', 'Belém']) await addStop(ada, 1, name)
    await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Belém'])
    await expect(connection(ada)).toHaveText('Online')
    await link.cut()
    await setClock(ada, leadMs)

    await rename(ada, 'Alfama', 'By Ada, earlier')
    await rename(grace, 'Alfama', 'By Grace, later')
    await rename(grace, 'Belém', 'By Grace, earlier')
    await rename(ada, 'Belém', 'By Ada, later')
    await expect(connection(grace)).toHaveText('Online')
    link.restore()

    await expectSameTimestamps(server, ada, tripId)
    for (const page of [ada, grace])
      await expect(stopsOn(page, 1)).toHaveText(['By Grace, later', 'By Ada, later'])
    expectSentNow(link)
  })
}

test('a catch-up that comes late does not correct what was sent since', async ({
  browser,
  server,
}) => {
  const { ada, grace, link, tripId } = await openTrip(browser, server)
  link.losesAcks = true
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await link.cut()
  link.losesAcks = false
  link.isNextCatchUpLate = true
  const catchUps = link.catchUpCount()
  link.restore()

  await expect.poll(link.catchUpCount).toBe(catchUps + 2)
  await expectSameTimestamps(server, ada, tripId)
  expect(link.sentDifferently()).toEqual([])
})

test('someone whose storage is full still sees what others change', async ({ browser, server }) => {
  const { ada, grace, link } = await openTrip(browser, server)
  await link.cut()
  // Text, because these tests are not compiled for a browser.
  await ada.evaluate(`{
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('no space left', 'QuotaExceededError')
    }
  }`)
  await addStop(grace, 1, 'Alfama')
  link.restore()

  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(ada)).toHaveText('Online')
})
