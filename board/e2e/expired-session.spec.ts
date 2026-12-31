import type { Page } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  connection,
  createTrip,
  newEmail,
  savedTripCount,
  signIn,
  stopsOn,
} from './trips.ts'

const expiry = (page: Page) =>
  page.getByRole('alert').filter({ hasText: 'Your sign-in has expired' })

async function typeCode(page: Page, server: RunningServer, email: string) {
  await page.getByLabel('Code').fill(await server.loggedCode(email))
  await page.getByRole('button', { name: 'Sign in' }).click()
}

test('an expired session stops syncing, but not reading and editing', async ({ page, server }) => {
  const email = newEmail()
  const context = page.context()
  await signIn(context, server, await server.createUser(email))
  const link = await SyncLink.of(context)
  const tripId = await createTrip(page, 'Lisbon')
  await page.goto('/')
  await page.getByRole('link', { name: 'Lisbon' }).click()
  await addStop(page, 1, 'Before')
  await expect(connection(page)).toHaveText('Online')

  await context.clearCookies()
  await link.cut()
  link.restore()
  await expect(expiry(page)).toBeVisible()
  link.clear()
  await addStop(page, 1, 'Meanwhile')
  await expect(stopsOn(page, 1)).toHaveText(['Before', 'Meanwhile'])
  await expect(connection(page)).toHaveText('Offline')

  // Also when the app is opened again.
  await page.goto('/')
  await expect(expiry(page)).toBeVisible()
  await page.getByRole('link', { name: 'Lisbon' }).click()
  await expect(stopsOn(page, 1)).toHaveText(['Before', 'Meanwhile'])
  await addStop(page, 2, 'After opening')
  await expect(stopsOn(page, 2)).toHaveText(['After opening'])
  expect(link.sent()).toEqual([])

  await expiry(page).getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByLabel('Email')).toHaveValue(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await typeCode(page, server, email)
  await expect(expiry(page)).toHaveCount(0)
  await expect(connection(page)).toHaveText('Online')
  await expect(stopsOn(page, 1)).toHaveText(['Before', 'Meanwhile'])
  // The trip, and three stops with their names.
  expect((await server.storedOperations(tripId)).length).toBeGreaterThanOrEqual(6)
  expect(link.acknowledged()).toHaveLength(4)
})

test('signing in again on an open trip is not a reconnect', async ({ page, server }) => {
  const email = newEmail()
  const context = page.context()
  await signIn(context, server, await server.createUser(email))
  const link = await SyncLink.of(context)
  await page.goto(`/trips/${await createTrip(page)}`)
  await expect(connection(page)).toHaveText('Online')
  await context.clearCookies()
  await link.cut()
  link.restore()
  await expiry(page).getByRole('button', { name: 'Sign in' }).click()
  link.clear()

  await page.getByRole('button', { name: 'Send code' }).click()
  await typeCode(page, server, email)

  await expect(connection(page)).toHaveText('Online')
  expect(link.reconnects()).toEqual([false])
})

test('tabs stay in step after the session has expired', async ({ page, server }) => {
  const email = newEmail()
  const context = page.context()
  await signIn(context, server, await server.createUser(email))
  const link = await SyncLink.of(context)
  const address = `/trips/${await createTrip(page)}`
  const other = await context.newPage()
  for (const tab of [page, other]) {
    await tab.goto(address)
    await expect(connection(tab)).toHaveText('Online')
  }
  await context.clearCookies()
  await link.cut()
  link.restore()
  await expect(connection(page)).toHaveText('Offline')

  await addStop(page, 1, 'Alfama')
  await expect(stopsOn(other, 1)).toHaveText(['Alfama'])
  await addStop(other, 1, 'Belém')
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém'])

  await signIn(context, server, await server.createUser(email))
  await page.reload()
  for (const tab of [page, other]) await expect(connection(tab)).toHaveText('Online')
})

test('signing in again also saves trips that were not copied yet', async ({ page, server }) => {
  const email = newEmail()
  const context = page.context()
  await signIn(context, server, await server.createUser(email))
  const link = await SyncLink.of(context)
  await link.cut()
  await createTrip(page, 'Porto')
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Porto' })).toBeVisible()
  await context.clearCookies()
  link.restore()
  await page.reload()
  await expiry(page).getByRole('button', { name: 'Sign in' }).click()
  expect(await savedTripCount(page)).toBe(0)

  await page.getByRole('button', { name: 'Send code' }).click()
  await typeCode(page, server, email)

  await expect.poll(() => savedTripCount(page)).toBe(1)
})

test('a sign-in in one tab counts for the others, also as someone else', async ({
  page,
  server,
}) => {
  const [email, graceEmail] = [newEmail(), newEmail()]
  const context = page.context()
  await signIn(context, server, await server.createUser(email))
  const tripId = await createTrip(page, 'Lisbon')
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  const other = await context.newPage()
  await other.goto('/')
  await expect(other.getByRole('link', { name: 'Lisbon' })).toBeVisible()
  await context.clearCookies()
  await page.goto('/')
  await expiry(page).getByRole('button', { name: 'Sign in' }).click()

  await page.getByLabel('Email').fill(graceEmail)
  await page.getByRole('button', { name: 'Send code' }).click()
  await typeCode(page, server, graceEmail)

  for (const tab of [page, other]) {
    await expect(tab.getByText(`Signed in as ${graceEmail}`)).toBeVisible()
    await expect(tab.getByText('You have no trips yet')).toBeVisible()
  }
})

test('a code can still be typed after the phone has closed the app', async ({ page, server }) => {
  const email = newEmail()
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page.getByLabel('Code')).toBeVisible()

  const context = page.context()
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto('/')
  await expect(reopened.getByText(email)).toBeVisible()
  await typeCode(reopened, server, email)

  await expect(reopened.getByText('You have no trips yet')).toBeVisible()
})
