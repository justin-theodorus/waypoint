import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  changeRole,
  connection,
  createTrip,
  day,
  newEmail,
  openBrowser,
  stopsOn,
} from './trips.ts'

/** Where the board stops, and where the server does (ADR 0034). */
const BOARD_LIMIT = 20_000
const SERVER_LIMIT = 25_000

const alert = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text })
const almostFull = (page: Page, left: string) =>
  alert(page, `This trip is almost full. It can take at most ${left}.`)
const full = (page: Page) => alert(page, 'This trip is full, so it cannot be changed any more.')
const notAccepted = (page: Page) =>
  page.getByRole('list', { name: 'Changes that were not accepted' })

test.slow()

test('editors are told before a trip is full, and then can only read it, and its owner delete it', async ({
  browser,
  server,
}) => {
  const email = newEmail()
  const veraEmail = newEmail()
  const ada = await openBrowser(browser, server, email)
  const vera = await openBrowser(browser, server, veraEmail)
  const tripId = await createTrip(ada, 'Lisbon')
  await server.addMember(tripId, veraEmail, 'viewer')
  await server.lengthenTrip(tripId, email, BOARD_LIMIT - 1_001)
  for (const page of [ada, vera]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  await expect(alert(ada, 'This trip')).toHaveCount(0)

  await addStop(ada, 1, 'Alfama')
  await expect(almostFull(ada, '999 more changes')).toBeVisible()

  // Others go on, and everyone hears of it.
  await server.lengthenTrip(tripId, email, BOARD_LIMIT - 1)
  await expect(almostFull(ada, '1 more change')).toBeVisible()
  await addStop(ada, 1, 'Sintra')

  await expect(full(ada)).toContainText('You can still share it, manage its members and delete it.')
  await expect(connection(ada)).toHaveText('Online')
  await expect(ada.getByLabel('New stop on day 1')).toHaveCount(0)
  await expect(ada.getByRole('button', { name: /^(Edit trip|Add a day|Vote|Move)/ })).toHaveCount(0)
  await ada.getByRole('tab', { name: 'Expenses' }).click()
  await expect(ada.getByRole('button', { name: /^Add/ })).toHaveCount(0)
  await ada.getByRole('tab', { name: 'History' }).click()
  await expect(
    ada
      .getByRole('region', { name: 'History' })
      .getByText(/Sintra/)
      .first(),
  ).toBeVisible()
  await expect(ada.getByRole('button', { name: /^Restore/ })).toHaveCount(0)

  // Everyone reads all of it. The limit says nothing new to someone who cannot change it anyway.
  await expect(stopsOn(vera, 1).filter({ hasText: 'Sintra' })).toBeVisible()
  await expect(full(vera)).toHaveCount(0)
  await expect(vera.getByRole('button', { name: 'Delete trip' })).toHaveCount(0)
  await ada.reload()
  await expect(stopsOn(ada, 1).filter({ hasText: 'Sintra' })).toBeVisible()

  await changeRole(ada, tripId, veraEmail, 'editor')
  await expect(full(vera)).toBeVisible()
  await expect(full(vera)).not.toContainText('delete it')
  await ada.getByRole('button', { name: 'Delete trip' }).click()
  await ada.getByRole('alertdialog').getByRole('button', { name: 'Delete trip' }).click()
  await expect(ada.getByText('You have no trips yet')).toBeVisible()
  await expect(alert(vera, 'This trip does not exist')).toBeVisible()
})

test('what was made offline still arrives after the board has stopped everyone', async ({
  browser,
  server,
}) => {
  const email = newEmail()
  const graceEmail = newEmail()
  const ada = await openBrowser(browser, server, email)
  const grace = await openBrowser(browser, server, graceEmail)
  const link = await SyncLink.of(grace.context())
  const tripId = await createTrip(ada, 'Lisbon')
  await server.addMember(tripId, graceEmail, 'editor')
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  await link.cut()
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])

  await server.lengthenTrip(tripId, email, BOARD_LIMIT)
  await expect(full(ada)).toBeVisible()
  await expect(stopsOn(ada, 1).filter({ hasText: 'Alfama' })).toHaveCount(0)
  link.restore()

  await expect(stopsOn(ada, 1).filter({ hasText: 'Alfama' })).toBeVisible()
  await expect(full(grace)).toBeVisible()
  await expect(connection(grace)).toHaveText('Online')
  await expect(notAccepted(grace)).toHaveCount(0)
})

test('what a full trip does not take is listed with the reason, and the rest stays', async ({
  browser,
  server,
}) => {
  const email = newEmail()
  const graceEmail = newEmail()
  const ada = await openBrowser(browser, server, email)
  const grace = await openBrowser(browser, server, graceEmail)
  const link = await SyncLink.of(grace.context())
  const tripId = await createTrip(ada, 'Lisbon')
  await server.addMember(tripId, graceEmail, 'editor')
  await grace.goto(`/trips/${tripId}`)
  await expect(connection(grace)).toHaveText('Online')

  // Something that was not accepted for another reason is still on the list.
  await link.cut()
  await addStop(grace, 1, 'Cascais')
  await expect(stopsOn(grace, 1)).toHaveText(['Cascais'])
  await changeRole(ada, tripId, graceEmail, 'viewer')
  link.restore()
  await expect(notAccepted(grace)).toContainText('Added Cascais to Day 1')
  await changeRole(ada, tripId, graceEmail, 'editor')

  await expect(day(grace, 1).getByLabel('New stop on day 1')).toBeVisible()
  await link.cut()
  for (const name of ['Alfama', 'Sintra', 'Belém']) await addStop(grace, 1, name)
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Sintra', 'Belém'])
  await server.lengthenTrip(tripId, email, SERVER_LIMIT - 2)
  link.restore()

  await expect(alert(grace, '3 changes you made to Lisbon were not accepted')).toBeVisible()
  await expect(grace.getByText('The trip was full when they arrived.')).toBeVisible()
  await expect(notAccepted(grace)).toHaveCount(2)
  await expect(notAccepted(grace).last().getByRole('listitem')).toContainText([
    'Added Sintra to Day 1',
    'Added Belém to Day 1',
  ])
  await expect(stopsOn(grace, 1).filter({ hasText: 'Alfama' })).toBeVisible()
  await expect(stopsOn(grace, 1).filter({ hasText: /Sintra|Belém/ })).toHaveCount(0)
  await expect(full(grace)).toBeVisible()
  await expect(connection(grace)).toHaveText('Online')
  expect(await server.storedOperations(tripId)).toHaveLength(SERVER_LIMIT)

  const downloading = grace.waitForEvent('download')
  await grace.getByRole('button', { name: 'Save as a file' }).click()
  const text = await readFile(await (await downloading).path(), 'utf8')
  expect(text).toMatch(
    /^3 changes to Lisbon not accepted\n\nThis happens .+\n\n.+\nAdded Cascais to Day 1\n\nThe trip was full .+\n\n.+\nAdded Sintra to Day 1\n\n.+\nAdded Belém to Day 1\n$/,
  )
})

test('signing out asks before it deletes what a full trip did not take', async ({
  browser,
  server,
}) => {
  const email = newEmail()
  const ada = await openBrowser(browser, server, email)
  const link = await SyncLink.of(ada.context())
  const tripId = await createTrip(ada, 'Lisbon')
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await server.lengthenTrip(tripId, email, SERVER_LIMIT)
  link.restore()
  await expect(ada.getByText('The trip was full when they arrived.')).toBeVisible()

  await ada.getByRole('link', { name: 'Your trips' }).click()
  await ada.getByRole('button', { name: 'Sign out' }).click()
  const question = ada.getByRole('alertdialog')
  await expect(question).toContainText(
    'You made changes to 1 trip that were not sent or not accepted.',
  )
  await question.getByRole('button', { name: 'Cancel' }).click()
  await ada.goto(`/trips/${tripId}`)
  await expect(notAccepted(ada)).toContainText('Added Alfama to Day 1')
})
