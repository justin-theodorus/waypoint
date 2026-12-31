import { type Browser, chromium } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { replicaOf, SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  changeRole,
  connection,
  createTrip,
  day,
  deleteDay,
  handle,
  moveStop,
  newEmail,
  openBrowser,
  openSharedTrip,
  signIn,
  stopsOn,
} from './trips.ts'

test('changes made without a network merge when it is back', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }

  await ada.context().setOffline(true)
  await expect(connection(ada)).toHaveText('Offline')
  await addStop(ada, 1, 'Belém Tower')
  await addStop(ada, 1, 'Pastéis de Belém')
  await addStop(grace, 1, 'Time Out Market')
  await addStop(grace, 2, 'Sintra')
  await expect(stopsOn(grace, 2)).toHaveText(['Sintra'])
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower', 'Pastéis de Belém'])
  await ada.context().setOffline(false)

  await expect(connection(ada)).toHaveText('Online')
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveCount(3)
    await expect(stopsOn(page, 2)).toHaveText(['Sintra'])
  }
  const merged = await stopsOn(ada, 1).allTextContents()
  await expect(stopsOn(grace, 1)).toHaveText(merged)
  await expect(ada.getByRole('alert')).toHaveCount(0)
})

test('pending changes survive a reload and are sent later', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Before')
  await expect(connection(ada)).toHaveText('Online')

  await link.cut()
  await addStop(ada, 1, 'Meanwhile')
  await expect(stopsOn(ada, 1)).toHaveText(['Before', 'Meanwhile'])
  await ada.reload()

  await expect(stopsOn(ada, 1)).toHaveText(['Before', 'Meanwhile'])
  await expect(connection(ada)).toHaveText('Offline')
  await addStop(ada, 1, 'After the reload')
  await expect(stopsOn(ada, 1)).toHaveCount(3)
  link.restore()

  await expect(connection(ada)).toHaveText('Online')
  const elsewhere = await browser.newContext({ baseURL: server.url })
  await elsewhere.addCookies(await ada.context().cookies())
  const other = await elsewhere.newPage()
  await other.goto(`/trips/${tripId}`)
  await expect(stopsOn(other, 1)).toHaveText(['Before', 'Meanwhile', 'After the reload'])
})

test('pending changes survive closing the browser', async ({ server }, testInfo) => {
  const profile = testInfo.outputPath('profile')
  const launch = () => chromium.launchPersistentContext(profile, { baseURL: server.url })
  let context = await launch()
  await signIn(context, server, await server.createUser(newEmail()))
  let page = await context.newPage()
  const tripId = await createTrip(page)
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  await context.setOffline(true)
  await addStop(page, 2, 'Sintra')
  await expect(stopsOn(page, 2)).toHaveText(['Sintra'])
  await context.close()

  context = await launch()
  try {
    const link = await SyncLink.of(context)
    page = await context.newPage()
    await page.goto(`/trips/${tripId}`)

    await expect(connection(page)).toHaveText('Online')
    await expect(stopsOn(page, 2)).toHaveText(['Sintra'])
    // The stop and its name.
    expect(link.acknowledged()).toHaveLength(2)
  } finally {
    await context.close()
  }
})

test('after a lost acknowledgement only missing operations travel', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await grace.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')

  link.losesAcks = true
  await addStop(ada, 1, 'Stored')
  await expect(stopsOn(grace, 1)).toHaveText(['Stored'])
  await expect(connection(ada)).toHaveText('Syncing')
  await link.cut()
  await addStop(ada, 1, 'Not sent yet')
  await expect(stopsOn(ada, 1)).toHaveCount(2)
  await addStop(grace, 2, 'Sintra')
  await expect(connection(grace)).toHaveText('Online')
  link.clear()
  link.losesAcks = false
  link.restore()

  await expect(connection(ada)).toHaveText('Online')
  await expect(stopsOn(ada, 2)).toHaveText(['Sintra'])
  // Each stop is two operations, the stop and its name.
  expect(link.sent()).toHaveLength(2)
  expect(link.received()).toHaveLength(2)
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Stored', 'Not sent yet'])
  }
})

test('pending changes are sent without opening their trip again', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada, 'Lisbon')
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])

  await ada.getByRole('link', { name: 'Your trips' }).click()
  await expect(ada.getByRole('link', { name: 'Lisbon' })).toBeVisible()
  link.restore()

  await expect.poll(link.acknowledged).toHaveLength(2)
})

test('another user gets a new replica, and nobody uses the old one again', async ({
  browser,
  server,
}) => {
  const [adaSession, graceEmail] = [await server.createUser(newEmail()), newEmail()]
  const graceSession = await server.createUser(graceEmail)
  const context = await browser.newContext({ baseURL: server.url })
  await signIn(context, server, adaSession)
  const page = await context.newPage()
  const tripId = await createTrip(page)
  await server.addMember(tripId, graceEmail, 'editor')
  const link = await SyncLink.of(context)
  await page.goto(`/trips/${tripId}`)
  await addStop(page, 1, 'Ada was here')
  await expect(connection(page)).toHaveText('Online')
  const adaReplica = replicaOf(link.sent()[0])
  await link.cut()
  await addStop(page, 1, 'Ada was offline')
  await expect(stopsOn(page, 1)).toHaveCount(2)

  await signIn(context, server, graceSession)
  link.clear()
  link.restore()
  await page.goto(`/trips/${tripId}`)
  // What Ada did offline is not Grace's to send.
  await expect(stopsOn(page, 1)).toHaveText(['Ada was here'])
  await addStop(page, 2, 'Grace')
  await expect(connection(page)).toHaveText('Online')
  const graceReplica = replicaOf(link.sent()[0])

  await signIn(context, server, adaSession)
  await page.goto(`/trips/${tripId}`)
  await expect(stopsOn(page, 1)).toHaveText(['Ada was here', 'Ada was offline'])
  await expect(connection(page)).toHaveText('Online')
  link.clear()
  await addStop(page, 3, 'Ada again')
  await expect.poll(link.acknowledged).toHaveLength(2)
  const newReplica = replicaOf(link.sent()[0])

  expect(new Set([adaReplica, graceReplica, newReplica]).size).toBe(3)
})

test('nothing is sent for one user while another is signed in', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const graceEmail = newEmail()
  const graceSession = await server.createUser(graceEmail)
  await server.addMember(tripId, graceEmail, 'editor')
  const adaCookies = await ada.context().cookies()
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])

  await signIn(ada.context(), server, graceSession)
  link.restore()
  await expect(ada.getByLabel('Email')).toBeVisible()
  expect(link.sent()).toEqual([])

  await ada.context().addCookies(adaCookies)
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
})

test('a browser that lost its storage carries on as a new replica', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Kept by the server')
  await expect(connection(ada)).toHaveText('Online')
  const oldReplica = replicaOf(link.sent()[0])

  const devtools = await ada.context().newCDPSession(ada)
  await devtools.send('Storage.clearDataForOrigin', {
    origin: new URL(server.url).origin,
    storageTypes: 'indexeddb',
  })
  link.clear()
  await addStop(ada, 1, 'Not saved')
  await expect(ada.getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible()
  await expect(stopsOn(ada, 1)).toHaveText(['Kept by the server'])
  await addStop(ada, 1, 'Saved')

  await expect.poll(link.acknowledged).toHaveLength(2)
  await expect(stopsOn(ada, 1)).toHaveText(['Kept by the server', 'Saved'])
  expect(replicaOf(link.sent()[0])).not.toBe(oldReplica)
  await expect(ada.getByRole('alert')).toHaveCount(0)
})

test('a change to the days is not lost without a word when the storage was lost', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await expect(connection(ada)).toHaveText('Online')
  const devtools = await ada.context().newCDPSession(ada)
  await devtools.send('Storage.clearDataForOrigin', {
    origin: new URL(server.url).origin,
    storageTypes: 'indexeddb',
  })

  await deleteDay(ada, 1)

  await expect(ada.getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible()
  await expect(ada.getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await expect(day(ada, 3)).toBeVisible()
})

/** Two tabs of one browser on the same trip. Offline, neither shows what the other changes. */
async function openTwoTabs(browser: Browser, server: RunningServer, dayCount?: number) {
  const first = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(first, 'Lisbon', dayCount)
  const link = await SyncLink.of(first.context())
  const second = await first.context().newPage()
  for (const page of [first, second]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  return { first, second, link }
}

test('tabs that are both offline never use the same sequence number', async ({
  browser,
  server,
}) => {
  const { first, second, link } = await openTwoTabs(browser, server)

  await link.cut()
  await Promise.all([addStop(first, 1, 'First tab'), addStop(second, 2, 'Second tab')])
  await expect(stopsOn(first, 1)).toHaveText(['First tab'])
  await expect(stopsOn(second, 2)).toHaveText(['Second tab'])
  await addStop(first, 3, 'First tab again')
  await expect(stopsOn(first, 3)).toHaveCount(1)
  link.restore()

  for (const page of [first, second]) {
    await expect(day(page, 1)).toContainText('First tab')
    await expect(day(page, 2)).toContainText('Second tab')
    await expect(day(page, 3)).toContainText('First tab again')
    await expect(connection(page)).toHaveText('Online')
  }
  expect(new Set(link.sent()).size).toBe(6)
})

test('a day that was already deleted is not deleted again, so there is nothing to undo', async ({
  browser,
  server,
}) => {
  const { first, second, link } = await openTwoTabs(browser, server)
  await link.cut()
  await deleteDay(first, 1)
  await expect(first.getByRole('button', { name: 'Undo' })).toBeVisible()

  await deleteDay(second, 1)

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
  const { first, second, link } = await openTwoTabs(browser, server, 59)
  await link.cut()
  await deleteDay(first, 59)
  await expect(day(first, 59)).toHaveCount(0)
  await second.getByRole('button', { name: 'Add a day' }).click()
  await expect(day(second, 59)).toContainText('Jun 28')
  await second.getByRole('button', { name: 'Add a day' }).click()
  await expect(day(second, 60)).toBeVisible()

  const undo = first.getByRole('button', { name: 'Undo' })
  await undo.click()

  await expect(day(first, 60)).toBeVisible()
  await expect(undo).toBeDisabled()
})

test('an open trip carries on after its replica was retired', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const context = ada.context()
  const adaCookies = await context.cookies()
  const link = await SyncLink.of(context)
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Alfama')
  await expect(connection(ada)).toHaveText('Online')
  const retired = replicaOf(link.sent()[0])

  await signIn(context, server, await server.createUser(newEmail()))
  const grace = await context.newPage()
  await grace.goto('/')
  await expect(grace.getByText('You have no trips yet')).toBeVisible()
  await context.addCookies(adaCookies)
  link.clear()
  await addStop(ada, 1, 'Belém')

  await expect(stopsOn(ada, 1)).toHaveText(['Alfama', 'Belém'])
  await expect(connection(ada)).toHaveText('Online')
  expect(link.acknowledged()).toHaveLength(2)
  expect(replicaOf(link.sent()[0])).not.toBe(retired)
})

test('a change refused while its trip is closed is reported when it is opened', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada, 'Lisbon')
  await server.addMember(tripId, graceEmail, 'editor')
  const link = await SyncLink.of(grace.context())
  await grace.goto(`/trips/${tripId}`)
  await expect(connection(grace)).toHaveText('Online')
  await link.cut()
  await addStop(grace, 1, 'Not allowed')
  await expect(stopsOn(grace, 1)).toHaveText(['Not allowed'])
  await changeRole(ada, tripId, graceEmail, 'viewer')

  await grace.getByRole('link', { name: 'Your trips' }).click()
  link.restore()
  await expect.poll(link.sent).toHaveLength(2)
  await grace.getByRole('link', { name: 'Lisbon' }).click()

  await expect(grace.getByRole('alert').filter({ hasText: 'not accepted' })).toBeVisible()
  await expect(stopsOn(grace, 1)).toHaveCount(0)
})

test('a viewer who is offline still sees a read-only board', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'viewer')
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Alfama')
  const link = await SyncLink.of(grace.context())
  await grace.goto(`/trips/${tripId}`)
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expect(connection(grace)).toHaveText('Online')

  await link.cut()
  await grace.reload()

  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expect(
    grace.getByRole('alert').filter({ hasText: 'You see the trip as it was' }),
  ).toBeVisible()
  await expect(grace.getByText('You can follow this trip, but not change it.')).toBeVisible()
  await expect(grace.getByRole('textbox')).toHaveCount(0)
  await expect(grace.getByRole('button')).toHaveCount(0)
})

// The database as it was before it kept roles.
const CREATE_FIRST_VERSION = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint', 1)
  opening.onerror = () => reject(opening.error)
  opening.onupgradeneeded = () => {
    for (const store of ['replica', 'operations', 'pending'])
      opening.result.createObjectStore(store)
  }
  opening.onsuccess = () => {
    opening.result.close()
    resolve()
  }
})`

test('a browser with an earlier version of the database keeps working', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  // A page of the same site that does not open the database.
  await ada.goto('/api/me')
  await ada.evaluate(CREATE_FIRST_VERSION)

  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Alfama')

  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(ada)).toHaveText('Online')
})

// Text, because these tests are not compiled for a browser.
const HOLD_STORAGE = `new Promise((resolve) => {
  const opening = indexedDB.open('waypoint')
  opening.onsuccess = () => {
    const transaction = opening.result.transaction('pending', 'readwrite')
    transaction.oncomplete = () => opening.result.close()
    window.isHeld = true
    const keepBusy = () => {
      if (window.isHeld) transaction.objectStore('pending').count().onsuccess = keepBusy
    }
    keepBusy()
    resolve()
  }
})`

test('changes made while an earlier one is being saved end up in the right order', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const name of ['First', 'Second']) await addStop(ada, 1, name)
  await expect(stopsOn(grace, 1)).toHaveText(['First', 'Second'])

  await ada.evaluate(HOLD_STORAGE)
  await moveStop(ada, 'First', 'ArrowDown')
  await addStop(ada, 1, 'Third')
  await addStop(ada, 1, 'Fourth')
  await moveStop(ada, 'Second', 'ArrowRight')
  await ada.evaluate('window.isHeld = false')

  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['First', 'Third', 'Fourth'])
    await expect(stopsOn(page, 2)).toHaveText(['Second'])
  }
  await expect(handle(ada, 'Second')).toBeFocused()

  // Not when the focus is somewhere else by the time that a move is saved.
  await ada.evaluate(HOLD_STORAGE)
  await moveStop(ada, 'Second', 'ArrowRight')
  await ada.getByLabel('New stop on day 1').focus()
  await ada.evaluate('window.isHeld = false')
  await expect(stopsOn(ada, 3)).toHaveText(['Second'])
  await expect(ada.getByLabel('New stop on day 1')).toBeFocused()
})

test('a connection lost in the middle of a catch-up shows as offline', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  link.losesAcks = true
  await addStop(ada, 1, 'Alfama')
  await expect.poll(link.acknowledged).toHaveLength(2)
  await link.cut()
  await expect(connection(ada)).toHaveText('Offline')

  await ada.evaluate(HOLD_STORAGE)
  link.clear()
  link.losesAcks = false
  link.restore()
  await expect.poll(link.catchUpCount).toBe(1)
  // Time to start on the catch-up, which now waits for the storage.
  await ada.waitForTimeout(200)
  await link.cut()
  await expect(connection(ada)).toHaveText('Offline')
  await ada.evaluate('window.isHeld = false')
  await ada.waitForTimeout(200)

  // Not retried, because the next attempt to connect would hide a mistake.
  expect(await connection(ada).textContent()).toBe('Offline')
  await addStop(ada, 1, 'Belém')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama', 'Belém'])
  link.restore()
  await expect(connection(ada)).toHaveText('Online')
})
