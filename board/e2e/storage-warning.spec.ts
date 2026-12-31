import type { Page } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { addStop, connection, createTrip, newEmail, signIn, stopsOn } from './trips.ts'

const warning = (page: Page) =>
  page.getByRole('alert').filter({ hasText: 'may delete the changes you have not sent yet' })

/** Have the browser answer like this when it is asked to keep what is saved. */
const answerWith = (isGranted: boolean) => `{
  let isPersisted = false
  StorageManager.prototype.persisted = async () => isPersisted
  StorageManager.prototype.persist = async () => (isPersisted = ${isGranted})
}`
const beMadeBy = (vendor: string) =>
  `Object.defineProperty(Navigator.prototype, 'vendor', { get: () => '${vendor}' })`
const BE_CHROME = beMadeBy('Google Inc.')
const BE_SAFARI = beMadeBy('Apple Computer, Inc.')
const BE_INSTALLED = `Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true })`

/** Someone who opened a trip, lost the connection and changed something. */
async function changeOffline(page: Page, server: RunningServer): Promise<SyncLink> {
  const context = page.context()
  await signIn(context, server, await server.createUser(newEmail()))
  const link = await SyncLink.of(context)
  await page.goto(`/trips/${await createTrip(page, 'Lisbon')}`)
  await expect(connection(page)).toHaveText('Online')
  await link.cut()
  await expect(connection(page)).toHaveText('Offline')
  await expect(warning(page)).toHaveCount(0)
  await addStop(page, 1, 'Alfama')
  await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
  return link
}

test('a browser that refuses to keep the changes is no secret', async ({ page, server }) => {
  await page.addInitScript(BE_CHROME)
  await page.addInitScript(answerWith(false))
  const link = await changeOffline(page, server)
  await createTrip(page, 'Porto')

  await expect(warning(page)).toContainText('install Waypoint from the browser menu')
  await page.getByRole('link', { name: 'Your trips' }).click()
  await expect(warning(page)).toBeVisible()
  // Another trip, without changes of its own.
  await page.getByRole('link', { name: 'Porto' }).click()
  await expect(connection(page)).toHaveText('Offline')
  await expect(warning(page)).toBeVisible()

  link.restore()
  await expect(warning(page)).toHaveCount(0)
})

test('nothing warns about changes that the browser keeps', async ({ page, server }) => {
  await page.addInitScript(BE_CHROME)
  await page.addInitScript(answerWith(true))
  await changeOffline(page, server)

  await expect(warning(page)).toHaveCount(0)
})

test('a Safari tab warns about changes and explains how to install the app', async ({
  page,
  server,
}) => {
  await page.addInitScript(answerWith(true))
  await page.addInitScript(BE_SAFARI)
  const link = await changeOffline(page, server)

  await expect(warning(page)).toContainText('choose Add to Home Screen in the Share menu')
  link.restore()
  await expect(connection(page)).toHaveText('Online')
  await expect(warning(page)).toHaveCount(0)
})

test('the app installed from Safari does not warn', async ({ page, server }) => {
  await page.addInitScript(answerWith(true))
  await page.addInitScript(BE_SAFARI)
  await page.addInitScript(BE_INSTALLED)
  await changeOffline(page, server)

  await expect(warning(page)).toHaveCount(0)
})
