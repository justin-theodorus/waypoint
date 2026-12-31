import type { Page } from '@playwright/test'
import { HostedBoard } from './hosted-board.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { addStop, connection, createTrip, newEmail, openBrowser, signIn, stopsOn } from './trips.ts'

const request = (page: Page) =>
  page.getByRole('alert').filter({ hasText: 'update Waypoint to see the latest changes' })

test('an outdated app sends what is pending, and then asks to update', async ({
  browser,
  server,
}, testInfo) => {
  const board = await HostedBoard.start(server, testInfo.outputPath('board'))
  const context = await browser.newContext({ baseURL: board.url })
  try {
    const email = newEmail()
    await signIn(context, server, await server.createUser(email))
    const link = await SyncLink.of(context)
    const page = await context.newPage()
    const tripId = await createTrip(page)
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
    await page.evaluate(`navigator.serviceWorker.ready.then(() => true)`)
    await link.cut()
    await addStop(page, 1, 'Alfama')
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
    await server.storeNewerOperation(tripId, email)
    await board.release('Version 2')
    link.holdsOperations = true
    link.restore()

    // It knows by now, but the changes come first.
    await expect.poll(link.errors).toEqual(['update_needed'])
    await expect.poll(link.sent).toHaveLength(2)
    await expect(connection(page)).toHaveText('Syncing')
    await expect(request(page)).toHaveCount(0)
    link.releaseOperations()

    await expect(request(page)).toBeVisible()
    await expect(connection(page)).toHaveText('Online')
    // The stop and its name.
    expect(link.acknowledged()).toHaveLength(2)
    const notice = page.getByRole('alert').filter({ hasText: 'A new version of Waypoint is ready' })
    await expect(notice.getByRole('button', { name: 'Update' })).toBeVisible()

    const otherTab = await context.newPage()
    await otherTab.goto(`/trips/${tripId}`)
    await expect(request(otherTab)).toBeVisible()
    await addStop(otherTab, 1, 'Belém')
    await expect.poll(link.acknowledged).toHaveLength(4)
    for (const tab of [page, otherTab]) {
      await expect(stopsOn(tab, 1)).toHaveText(['Alfama', 'Belém'])
      await expect(request(tab)).toBeVisible()
    }
  } finally {
    await context.close()
    await board.stop()
  }
})

test('an outdated app without a copy of the trip asks to update', async ({ browser, server }) => {
  const email = newEmail()
  const page = await openBrowser(browser, server, email)
  const tripId = await createTrip(page)
  await server.storeNewerOperation(tripId, email)

  await page.goto(`/trips/${tripId}`)

  await expect(request(page)).toBeVisible()
  await expect(page.getByText('Opening the trip.')).toHaveCount(0)
})
