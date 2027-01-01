import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'
import {
  addStop,
  createTrip,
  day,
  deleteStop,
  editor,
  handle,
  KEPT_IN_HISTORY,
  newEmail,
  openBrowser,
  openStop,
  PHONE,
  save,
} from './trips.ts'

async function createLink(owner: Page, role: 'Editor' | 'Viewer'): Promise<string> {
  await owner.getByLabel('Role', { exact: true }).selectOption(role)
  await owner.getByRole('button', { name: 'Create link' }).click()
  const link = owner.getByLabel('New link')
  await expect(link).toHaveValue(/#/)
  return link.inputValue()
}

test('someone signs in from an invite link and follows the trip as a viewer', async ({
  browser,
  page: grace,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await ada.getByRole('button', { name: 'Share' }).click()
  const link = await createLink(ada, 'Viewer')
  const email = newEmail()

  await grace.goto(link)
  await grace.getByLabel('Email').fill(email)
  await grace.getByRole('button', { name: 'Send code' }).click()
  await grace.getByLabel('Code').fill(await server.loggedCode(email))
  await grace.getByRole('button', { name: 'Sign in' }).click()

  await expect(grace.getByRole('heading', { name: 'Lisbon with friends' })).toBeVisible()
  expect(grace.url()).toBe(ada.url())
  await addStop(ada, 1, 'Belém Tower')
  await openStop(ada, 'Belém Tower')
  await editor(ada).getByLabel('Notes').fill('One\nTwo\nThree\nFour')
  await editor(ada).getByLabel('Link').fill('example.com/tickets')
  await save(ada)
  await expect(day(grace, 1).getByRole('listitem')).toContainText('Belém Tower')
  await expect(day(grace, 1).getByRole('link', { name: 'example.com' })).toBeVisible()
  // Viewers cannot open the stop, so its card does not shorten the notes.
  const notes = day(grace, 1).getByText('Four')
  expect(await notes.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0)
  await expect(grace.getByText('You can follow this trip, but not change it.')).toBeVisible()
  await expect(grace.getByRole('textbox')).toHaveCount(0)
  await expect(grace.getByRole('button')).toHaveCount(0)
})

test('on a phone, the owner reads that new members can read what was deleted', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail(), PHONE)
  const grace = await openBrowser(browser, server, newEmail())
  await ada.goto(`/trips/${await createTrip(ada)}`)
  const name = `Surprise for Grace ${'at the castle '.repeat(5)}`.trim()
  await addStop(ada, 1, name)

  await deleteStop(ada, name)
  const notice = ada.getByRole('status').filter({ hasText: 'Deleted Surprise for Grace' })
  await expect(notice).toContainText(KEPT_IN_HISTORY)
  await expect(ada.getByText(KEPT_IN_HISTORY)).toBeInViewport({ ratio: 1 })
  const undo = ada.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeInViewport({ ratio: 1 })
  await expect(undo).toHaveAccessibleDescription(`Deleted ${name}. ${KEPT_IN_HISTORY}`)

  await ada.getByRole('button', { name: 'Share' }).click()
  const warning =
    'Whoever joins can read everything ever written on this trip, also what was deleted.'
  await ada.getByText(warning).scrollIntoViewIfNeeded()
  await expect(ada.getByText(warning)).toBeInViewport({ ratio: 1 })
  await expect(ada.getByRole('button', { name: 'Create link' })).toHaveAccessibleDescription(
    warning,
  )

  await grace.goto(await createLink(ada, 'Viewer'))
  await grace.getByRole('tab', { name: 'History' }).click()
  await expect(grace.getByText(`deleted ${name}`)).toBeVisible()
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
  await openStop(grace, 'Time Out Market')

  await ada.getByLabel(`Role of ${graceEmail}`).selectOption('Viewer')
  await expect(editor(grace)).toHaveCount(0)
  await expect(handle(grace, 'Time Out Market')).toHaveCount(0)
  await expect(grace.getByLabel('New stop on day 1')).toHaveCount(0)
  await expect(day(grace, 1).getByRole('listitem')).toHaveText(['Time Out Market'])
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
