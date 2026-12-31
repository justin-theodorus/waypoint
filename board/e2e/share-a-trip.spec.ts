import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'
import { addStop, createTrip, day, newEmail, openBrowser } from './trips.ts'

async function createLink(owner: Page, role: 'Editor' | 'Viewer'): Promise<string> {
  await owner.getByLabel('Role', { exact: true }).selectOption(role)
  await owner.getByRole('button', { name: 'Create link' }).click()
  const link = owner.getByLabel('New link')
  await expect(link).toHaveValue(/#/)
  return link.inputValue()
}

test('someone signs in from an invite link and follows the trip as a viewer', async ({
  browser,
  page: guest,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await ada.getByRole('button', { name: 'Share' }).click()
  const link = await createLink(ada, 'Viewer')
  const email = newEmail()

  await guest.goto(link)
  await guest.getByLabel('Email').fill(email)
  await guest.getByRole('button', { name: 'Send code' }).click()
  await guest.getByLabel('Code').fill(await server.loggedCode(email))
  await guest.getByRole('button', { name: 'Sign in' }).click()

  await expect(guest.getByRole('heading', { name: 'Lisbon with friends' })).toBeVisible()
  expect(guest.url()).toBe(ada.url())
  await addStop(ada, 1, 'Belém Tower')
  await expect(day(guest, 1).getByRole('listitem')).toHaveText(['Belém Tower'])
  await expect(guest.getByText('You can follow this trip, but not change it.')).toBeVisible()
  await expect(guest.getByRole('textbox')).toHaveCount(0)
  await expect(guest.getByRole('button')).toHaveCount(0)
})

test('a new role shows at once on an open board', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'viewer')
  await grace.goto(`/trips/${tripId}`)
  await expect(day(grace, 1)).toBeVisible()
  await expect(grace.getByLabel('New stop on day 1')).toHaveCount(0)
  await ada.goto(`/trips/${tripId}`)
  await ada.getByRole('button', { name: 'Share' }).click()

  await ada.getByLabel(`Role of ${graceEmail}`).selectOption('Editor')
  await addStop(grace, 1, 'Time Out Market')
  await expect(day(ada, 1).getByRole('listitem')).toHaveText(['Time Out Market'])
  await expect(grace.getByRole('button', { name: 'Share' })).toHaveCount(0)

  await ada.getByLabel(`Role of ${graceEmail}`).selectOption('Viewer')
  await expect(grace.getByLabel('New stop on day 1')).toHaveCount(0)
})

test('a removed member loses the trip and cannot return with the link', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await ada.getByRole('button', { name: 'Share' }).click()
  const link = await createLink(ada, 'Editor')
  await grace.goto(link)
  await expect(day(grace, 1)).toBeVisible()
  await ada.reload()
  await ada.getByRole('button', { name: 'Share' }).click()

  await ada.getByRole('button', { name: `Remove ${graceEmail}` }).click()
  await ada.getByRole('button', { name: 'Remove', exact: true }).click()

  await expect(ada.getByText(graceEmail)).toHaveCount(0)
  await expect(ada.getByText('There are no open links.')).toBeVisible()
  await expect(
    grace.getByRole('alert').filter({ hasText: 'you are not a member of it' }),
  ).toBeVisible()
  await expect(grace.getByRole('region')).toHaveCount(0)
  await grace.goto('/')
  await grace.goto(link)
  await expect(
    grace.getByRole('alert').filter({ hasText: 'This invite link does not work' }),
  ).toBeVisible()
})

test('a revoked link stops working', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const eve = await openBrowser(browser, server, newEmail())
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await ada.getByRole('button', { name: 'Share' }).click()
  const link = await createLink(ada, 'Editor')

  await ada.getByRole('button', { name: 'Revoke' }).click()

  await expect(ada.getByText('There are no open links.')).toBeVisible()
  await expect(ada.getByLabel('New link')).toHaveCount(0)
  await eve.goto(link)
  await expect(
    eve.getByRole('alert').filter({ hasText: 'This invite link does not work' }),
  ).toBeVisible()
  await eve.getByRole('link', { name: 'Your trips' }).click()
  await expect(eve.getByText('You have no trips yet')).toBeVisible()
})
