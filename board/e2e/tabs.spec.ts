import type { Browser, Page } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  changeRole,
  connection,
  createTrip,
  day,
  deleteDay,
  holdStorage,
  newEmail,
  openBrowser,
  releaseStorage,
  stopsOn,
} from './trips.ts'

/** Tabs of one browser on the same trip, the first of which has the connection. */
async function openTabs(browser: Browser, server: RunningServer, dayCount?: number) {
  const email = newEmail()
  const first = await openBrowser(browser, server, email)
  const tripId = await createTrip(first, 'Lisbon', dayCount)
  const link = await SyncLink.of(first.context())
  await first.goto(`/trips/${tripId}`)
  await expect(connection(first)).toHaveText('Online')
  const second = await openTab(first, tripId)
  return { first, second, tabs: [first, second], link, tripId, email }
}

async function openTab(other: Page, tripId: string): Promise<Page> {
  const page = await other.context().newPage()
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  return page
}

/** Another member with the trip open in a browser of their own. */
async function openAsMember(browser: Browser, server: RunningServer, tripId: string) {
  const email = newEmail()
  const page = await openBrowser(browser, server, email)
  await server.addMember(tripId, email, 'editor')
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  return page
}

// Text, because these tests are not compiled for a browser.
const show = (page: Page, visibility: 'visible' | 'hidden') =>
  page.evaluate(`{
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => '${visibility}',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }`)

/** The page hears that it has read its copy of the trip only when finishReading is called. */
const FINISH_READING_THE_COPY_LATE = `{
  const { get } = IDBObjectStore.prototype
  const { transaction: begin } = IDBDatabase.prototype
  const reading = new WeakSet()
  IDBObjectStore.prototype.get = function (key) {
    if (this.name === 'roles') reading.add(this.transaction)
    return get.call(this, key)
  }
  IDBDatabase.prototype.transaction = function (...options) {
    const transaction = begin.apply(this, options)
    const listen = transaction.addEventListener.bind(transaction)
    transaction.addEventListener = (type, listener) =>
      listen(type, (event) => {
        if (type === 'complete' && reading.has(transaction) && !window.finishReading)
          window.finishReading = () => listener(event)
        else listener(event)
      })
    return transaction
  }
}`

/** Every operation of the trip once, and none missing. */
async function expectGapless(server: RunningServer, tripId: string, madeHere: readonly string[]) {
  const stored = await server.storedOperations(tripId)
  expect(new Set(stored).size).toBe(stored.length)
  const made = new Set(madeHere)
  expect(stored).toEqual(expect.arrayContaining([...made]))
  const seqs = [...made].map((id) => Number(id.split(' ')[1])).toSorted((a, b) => a - b)
  expect(seqs).toEqual(seqs.map((_, index) => index + 1))
}

test('several tabs are one connection, and any of them can be used', async ({
  browser,
  server,
}) => {
  const { first, second, link, tripId } = await openTabs(browser, server)
  const third = await openTab(first, tripId)
  const grace = await openAsMember(browser, server, tripId)

  await addStop(first, 1, 'Alfama')
  await addStop(second, 2, 'Belém')
  await addStop(grace, 3, 'Sintra')

  for (const page of [first, second, third, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
    await expect(stopsOn(page, 2)).toHaveText(['Belém'])
    await expect(stopsOn(page, 3)).toHaveText(['Sintra'])
    await expect(connection(page)).toHaveText('Online')
  }
  expect(link.openCount()).toBe(1)
  expect(link.catchUpCount()).toBe(1)
  expect(link.sent()).toHaveLength(4)
})

test('a change in one tab shows in the others while offline', async ({ browser, server }) => {
  const { first, second, tabs, link, tripId } = await openTabs(browser, server)

  await link.cut()
  for (const page of tabs) await expect(connection(page)).toHaveText('Offline')
  await addStop(first, 1, 'First tab')
  await expect(stopsOn(second, 1)).toHaveText(['First tab'])
  await addStop(second, 1, 'Second tab')
  await expect(stopsOn(first, 1)).toHaveText(['First tab', 'Second tab'])
  const third = await first.context().newPage()
  await third.goto(`/trips/${tripId}`)
  await expect(stopsOn(third, 1)).toHaveText(['First tab', 'Second tab'])
  await expect(connection(third)).toHaveText('Offline')
  link.restore()

  for (const page of [first, second, third]) await expect(connection(page)).toHaveText('Online')
  expect(link.sent()).toHaveLength(4)
})

test('a snapshot that one tab receives reaches the others', async ({ browser, server }) => {
  const { first, second, tabs, link, tripId, email } = await openTabs(browser, server)
  await link.cut()
  await addStop(second, 2, 'Pending')
  await expect(stopsOn(first, 2)).toHaveText(['Pending'])
  await server.addLongHistory(tripId, email, 'Belém Tower')
  link.restore()

  for (const page of tabs) {
    await expect(stopsOn(page, 1)).toHaveText(['Belém Tower'])
    await expect(stopsOn(page, 2)).toHaveText(['Pending'])
    await expect(connection(page)).toHaveText('Online')
  }
  expect(link.snapshotCount()).toBe(1)
  await addStop(second, 1, 'Alfama')
  for (const page of tabs) await expect(stopsOn(page, 1)).toHaveCount(2)
})

test('tabs that change the trip at once never use the same sequence number', async ({
  browser,
  server,
}) => {
  const { first, second, tabs, link, tripId } = await openTabs(browser, server)
  const grace = await openAsMember(browser, server, tripId)
  const names = Array.from({ length: 8 }, (_, index) => `${index + 1}`)
  const addAll = async (page: Page, dayNumber: number) => {
    for (const name of names) await addStop(page, dayNumber, name)
  }

  await Promise.all([addAll(first, 1), addAll(second, 2)])
  await link.cut()
  await Promise.all([addAll(first, 2), addAll(second, 1)])
  await expect(stopsOn(first, 1)).toHaveCount(16)
  await expect(stopsOn(second, 2)).toHaveCount(16)
  link.restore()

  for (const page of tabs) await expect(connection(page)).toHaveText('Online')
  for (const dayNumber of [1, 2]) {
    await expect(stopsOn(grace, dayNumber)).toHaveCount(16)
    const merged = await stopsOn(grace, dayNumber).allTextContents()
    for (const page of tabs) await expect(stopsOn(page, dayNumber)).toHaveText(merged)
  }
  await expectGapless(server, tripId, link.sent())
  expect(new Set(link.sent()).size).toBe(64)
})

test('another tab takes over when the connected one closes in the middle of syncing', async ({
  browser,
  server,
}) => {
  const { first, second, link, tripId } = await openTabs(browser, server)
  const third = await openTab(first, tripId)
  const grace = await openAsMember(browser, server, tripId)

  // The server stores what is sent, but the tab that sent it never hears so.
  link.losesAcks = true
  await Promise.all([
    addStop(first, 1, 'By the connected tab'),
    addStop(second, 2, 'By another tab'),
    addStop(third, 3, 'By a third tab'),
  ])
  await expect(stopsOn(grace, 3)).toHaveCount(1)
  await expect(connection(second)).toHaveText('Syncing')
  await Promise.all([first.close(), addStop(second, 2, 'While it closes')])
  link.losesAcks = false

  await addStop(third, 3, 'Afterwards')
  for (const page of [second, third, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['By the connected tab'])
    await expect(stopsOn(page, 2)).toHaveText(['By another tab', 'While it closes'])
    await expect(stopsOn(page, 3)).toHaveText(['By a third tab', 'Afterwards'])
    await expect(connection(page)).toHaveText('Online')
  }
  expect(link.openCount()).toBe(1)
  await expectGapless(server, tripId, link.sent())
})

test('another tab takes over when the connected one crashes', async ({ browser, server }) => {
  const { first, second, link } = await openTabs(browser, server)
  await link.cut()
  await addStop(first, 1, 'Before the crash')
  await expect(stopsOn(first, 1)).toHaveCount(1)
  link.restore()

  const devtools = await first.context().newCDPSession(first)
  const crashed = first.waitForEvent('crash')
  void devtools.send('Page.crash').catch(() => undefined)
  await crashed

  await addStop(second, 1, 'After the crash')
  await expect(stopsOn(second, 1)).toHaveText(['Before the crash', 'After the crash'])
  await expect(connection(second)).toHaveText('Online')
  expect(new Set(link.acknowledged()).size).toBe(4)
})

test('what a tab saved but did not tell before it died still reaches everyone', async ({
  browser,
  server,
}) => {
  const { first, second, link, tripId } = await openTabs(browser, server)
  const others = [await openTab(first, tripId), await openTab(first, tripId)]
  await second.evaluate('BroadcastChannel.prototype.postMessage = () => undefined')
  await addStop(second, 1, 'Never told')
  await expect(stopsOn(second, 1)).toHaveText(['Never told'])
  await second.close()
  expect(link.sent()).toEqual([])

  await first.close()

  for (const page of others) await expect(stopsOn(page, 1)).toHaveText(['Never told'])
  await expect.poll(link.acknowledged).toHaveLength(2)
})

test('a page that the browser keeps after leaving it gives up the connection', async ({
  browser,
  server,
}) => {
  const { first, second, tabs, link } = await openTabs(browser, server)
  await first.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide'))")

  await addStop(second, 1, 'Alfama')
  await expect.poll(link.acknowledged).toHaveLength(2)
  expect(link.openCount()).toBe(1)
  await first.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow'))")

  await addStop(first, 1, 'Belém')
  for (const page of tabs) {
    await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém'])
    await expect(connection(page)).toHaveText('Online')
  }
  expect(link.openCount()).toBe(1)
})

test('without locks every tab connects for itself and stays connected', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.context().addInitScript('delete Navigator.prototype.locks')
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  // Longer than a tab waits for another one to answer.
  await ada.waitForTimeout(1_500)
  await addStop(ada, 1, 'Alfama')
  await expect.poll(link.acknowledged).toHaveLength(2)

  const second = await openTab(ada, tripId)
  await addStop(second, 1, 'Belém')

  expect(link.openCount()).toBe(2)
  for (const page of [ada, second]) {
    await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém'])
    await expect(connection(page)).toHaveText('Online')
  }
})

test('a tab that opens while changes are acknowledged does not wait for them', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const link = await SyncLink.of(ada.context())
  const address = `/trips/${await createTrip(ada)}`
  await ada.goto(address)
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])

  const second = await ada.context().newPage()
  await second.addInitScript(FINISH_READING_THE_COPY_LATE)
  await second.goto(address)
  await second.waitForFunction('window.finishReading')
  link.restore()
  await expect(connection(ada)).toHaveText('Online')
  await second.evaluate('window.finishReading()')

  await expect(stopsOn(second, 1)).toHaveText(['Alfama'])
  await expect(connection(second)).toHaveText('Online')
})

test('the tab that is shown takes over from one that is hidden', async ({ browser, server }) => {
  const { first, second, tabs, link } = await openTabs(browser, server)
  await show(second, 'hidden')
  expect(link.catchUpCount()).toBe(1)

  await show(first, 'hidden')
  await show(second, 'visible')

  await expect.poll(link.catchUpCount).toBe(2)
  await addStop(first, 1, 'Alfama')
  for (const page of tabs) {
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
    await expect(connection(page)).toHaveText('Online')
  }
  expect(link.openCount()).toBe(1)
})

test('taking over is not a reconnect, also long after a lost connection', async ({
  browser,
  server,
}) => {
  const { first, second, tabs, link } = await openTabs(browser, server)
  await show(second, 'hidden')
  await link.cut()
  for (const page of tabs) await expect(connection(page)).toHaveText('Offline')

  await show(first, 'hidden')
  await show(second, 'visible')
  link.restore()
  await expect.poll(link.catchUpCount).toBe(2)
  await show(second, 'hidden')
  await show(first, 'visible')
  await expect.poll(link.catchUpCount).toBe(3)

  expect(link.reconnects()).toEqual([false, false, false])
})

test('a tab takes over from one that the phone has suspended', async ({ browser, server }) => {
  const { first, second, tabs, link } = await openTabs(browser, server)
  await show(second, 'hidden')
  await show(first, 'hidden')
  // It keeps its lock and its connection, but answers nobody.
  const devtools = await first.context().newCDPSession(first)
  await devtools.send('Debugger.enable')
  const isPaused = new Promise((resolve) => devtools.once('Debugger.paused', resolve))
  void first.evaluate('debugger').catch(() => undefined)
  await isPaused

  await show(second, 'visible')
  await addStop(second, 1, 'Alfama')
  await expect(connection(second)).toHaveText('Online')
  await expect.poll(link.acknowledged).toHaveLength(2)
  await devtools.send('Debugger.resume')

  for (const page of tabs) {
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
    await expect(connection(page)).toHaveText('Online')
  }
  await expect.poll(link.openCount).toBe(1)
})

test('every tab follows a changed role and a refused change', async ({ browser, server }) => {
  const { first: ada, tripId } = await openTabs(browser, server)
  const email = newEmail()
  const first = await openBrowser(browser, server, email)
  await server.addMember(tripId, email, 'editor')
  const link = await SyncLink.of(first.context())
  await first.goto(`/trips/${tripId}`)
  await expect(connection(first)).toHaveText('Online')
  const tabs = [first, await openTab(first, tripId)]
  const readOnly = (page: Page) => page.getByText('You can follow this trip, but not change it.')
  await addStop(ada, 1, 'Allowed')
  for (const page of tabs) await expect(stopsOn(page, 1)).toHaveText(['Allowed'])

  await link.cut()
  for (const page of tabs) {
    await expect(connection(page)).toHaveText('Offline')
    await addStop(page, 1, 'Not allowed')
  }
  for (const page of tabs) await expect(stopsOn(page, 1)).toHaveCount(3)
  await changeRole(ada, tripId, email, 'viewer')
  link.restore()

  for (const page of tabs) {
    await expect(page.getByRole('alert').filter({ hasText: 'not accepted' })).toBeVisible()
    await expect(readOnly(page)).toBeVisible()
    await expect(stopsOn(page, 1)).toHaveText(['Allowed'])
    await expect(connection(page)).toHaveText('Online')
  }

  await changeRole(ada, tripId, email, 'editor')
  for (const page of tabs) {
    await expect(readOnly(page)).toHaveCount(0)
    await addStop(page, 2, 'Allowed again')
  }
  for (const page of [ada, ...tabs]) await expect(stopsOn(page, 2)).toHaveCount(2)
  expect(link.openCount()).toBe(1)
})

test('every tab carries on after the browser lost its storage', async ({ browser, server }) => {
  const { first, second, tabs, link, tripId } = await openTabs(browser, server)
  const grace = await openAsMember(browser, server, tripId)
  await addStop(first, 1, 'Kept by the server')
  await expect(stopsOn(second, 1)).toHaveCount(1)
  await expect(connection(first)).toHaveText('Online')
  const devtools = await first.context().newCDPSession(first)
  await devtools.send('Storage.clearDataForOrigin', {
    origin: new URL(server.url).origin,
    storageTypes: 'indexeddb',
  })

  await addStop(second, 1, 'Not saved')
  await expect(second.getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible()
  await expect.poll(link.catchUpCount).toBe(2)
  await addStop(second, 1, 'Second tab')
  await addStop(first, 2, 'First tab')

  for (const page of [...tabs, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Kept by the server', 'Second tab'])
    await expect(stopsOn(page, 2)).toHaveText(['First tab'])
    await expect(connection(page)).toHaveText('Online')
  }
})

test('a day that was already deleted is not deleted again, so there is nothing to undo', async ({
  browser,
  server,
}) => {
  const { first, second } = await openTabs(browser, server)
  await holdStorage(first)
  await deleteDay(first, 1)
  await deleteDay(second, 1)
  await releaseStorage(first)
  await expect(first.getByRole('button', { name: 'Undo' })).toBeVisible()

  // The menu hides the days while it closes.
  await expect(day(second, 2)).toBeVisible()
  await expect(day(second, 3)).toHaveCount(0)
  await addStop(second, 1, 'Belém')
  await expect(stopsOn(second, 1)).toHaveText(['Belém'])
  await expect(second.getByRole('button', { name: 'Undo' })).toHaveCount(0)
})

test('Undo stays when the days that were added meanwhile leave no room', async ({
  browser,
  server,
}) => {
  const { first, second } = await openTabs(browser, server, 59)
  await deleteDay(first, 59)
  await expect(day(second, 58)).toBeVisible()
  await expect(day(second, 59)).toHaveCount(0)
  await second.getByRole('button', { name: 'Add a day' }).click()
  await expect(day(second, 59)).toBeVisible()
  const undo = first.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeEnabled()

  await holdStorage(first)
  await second.getByRole('button', { name: 'Add a day' }).click()
  await undo.click()
  await releaseStorage(first)

  await expect(day(first, 60)).toBeVisible()
  await expect(undo).toBeDisabled()
})
