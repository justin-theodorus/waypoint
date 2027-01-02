import type { Page } from '@playwright/test'
import { BaseMap } from './base-map.ts'
import { readBrowser } from './saved-copy.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addIdea,
  addStop,
  connection,
  createTrip,
  day,
  nameIn,
  newEmail,
  openBrowser,
  openLoneTab,
  PHONE,
  signIn,
  stopsInIdeas,
  stopsOn,
  voteButton,
} from './trips.ts'

const changeButton = (page: Page) => page.getByRole('button', { name: 'Change name' })
const input = (page: Page) => page.getByLabel('Name that others see')
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save' })
const nameNow = (page: Page) => page.getByText('Others see you as')
const people = (page: Page) =>
  page.getByRole('list', { name: 'On this trip now' }).getByRole('listitem')
const openTab = (page: Page, name: string) => page.getByRole('tab', { name }).click()

async function choose(page: Page, name: string) {
  await changeButton(page).click()
  await input(page).fill(name)
  await saveButton(page).click()
  await expect(input(page)).toHaveCount(0)
}

const idOf = async (page: Page) =>
  ((await (await page.request.get('/api/me')).json()) as { id: string }).id

/** Choose a name without the board. */
async function chooseElsewhere(page: Page, name: string) {
  const path = `/api/users/${await idOf(page)}/display-name`
  expect((await page.request.put(path, { data: { display_name: name } })).ok()).toBe(true)
}

async function expectVoter(page: Page, name: string) {
  await page.getByRole('button', { name: 'Who voted on Sintra' }).filter({ visible: true }).click()
  const votes = page.getByRole('dialog', { name: 'Votes on Sintra' })
  await expect(votes.getByRole('listitem')).toHaveText([name])
  await page.keyboard.press('Escape')
  await expect(votes).toHaveCount(0)
}

test('others see the chosen name everywhere once they connect again, also on old changes', async ({
  browser,
  server,
}) => {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const grace = await openBrowser(browser, server, graceEmail)
  await BaseMap.of(grace.context())
  const link = await SyncLink.of(grace.context())
  // Grace owns the trip, so that she sees the Share panel.
  const tripId = await createTrip(grace)
  await server.addMember(tripId, adaEmail, 'editor')
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  await addIdea(ada, 'Sintra')
  await voteButton(ada, 'yes', 'Sintra').click()
  await openTab(ada, 'Expenses')
  await ada.getByLabel('New traveller').fill('Countess')
  await ada.keyboard.press('Enter')
  await ada.getByRole('button', { name: 'Countess' }).click()
  await ada.getByLabel('Member').selectOption('You')
  await saveButton(ada).click()
  await expect(ada.getByRole('button', { name: 'Countess (you)' })).toBeVisible()
  await expect(people(grace)).toHaveText(['You', nameIn(adaEmail)])

  await grace.getByRole('button', { name: 'Share' }).click()
  const member = grace.getByRole('list', { name: 'Members' }).getByRole('listitem').nth(1)
  await expect(member).toContainText(adaEmail)

  const list = await ada.context().newPage()
  await list.goto('/')
  await expect(nameNow(list)).toHaveText(`Others see you as ${nameIn(adaEmail)}`)
  await choose(list, '  Ada Lovelace ')
  await expect(nameNow(list)).toHaveText('Others see you as Ada Lovelace')
  await link.drop()

  await expect(people(grace).nth(1)).toContainText('Ada Lovelace')
  await expect(member.getByText('Ada Lovelace')).toBeVisible()
  await expect(member.getByText(adaEmail)).toBeVisible()
  await openTab(ada, 'Plan')
  await day(ada, 1).hover()
  await expect(grace.getByTestId('pointer').locator('[data-name]')).toHaveAttribute(
    'data-name',
    'Ada Lovelace',
  )
  await expectVoter(grace, 'Ada Lovelace')
  await openTab(grace, 'Map')
  await grace.getByRole('button', { name: 'Place Sintra on the map' }).click()
  await grace.getByRole('region', { name: 'Map', exact: true }).click()
  await grace
    .getByRole('list', { name: 'On the map', exact: true })
    .getByRole('button', { name: 'Sintra', exact: true })
    .click()
  await expectVoter(grace, 'Ada Lovelace')
  await grace.keyboard.press('Escape')
  await openTab(grace, 'Expenses')
  await expect(
    grace.getByRole('list', { name: 'All travellers' }).getByRole('listitem'),
  ).toHaveText(['CountessAda Lovelace'])
  await grace.getByRole('button', { name: 'Countess' }).click()
  await expect(grace.getByLabel('Member').getByRole('option')).toHaveText([
    'Not a member',
    'You',
    'Ada Lovelace',
  ])
  await grace.keyboard.press('Escape')
  await openTab(grace, 'History')
  const history = grace.getByRole('region', { name: 'History' })
  await expect(history.getByText('Ada Lovelace added Sintra to Ideas')).toBeVisible()
  const linked = history.getByRole('listitem').filter({ hasText: 'linked Countess to a member' })
  await expect(linked.getByText('Ada Lovelace')).toHaveCount(2)
  await grace.getByRole('button', { name: 'Share' }).click()
  await expect(grace.getByText(nameIn(adaEmail))).toHaveCount(0)
})

test('the name is the same on another trip, and can be removed', async ({ browser, server }) => {
  const email = newEmail()
  const ada = await openBrowser(browser, server, email)
  const grace = await openBrowser(browser, server, newEmail())
  await ada.goto('/')
  await choose(ada, 'Ada')
  const names = async () => {
    const tripId = await createTrip(grace)
    await server.addMember(tripId, email, 'viewer')
    await ada.goto(`/trips/${tripId}`)
    await grace.goto(`/trips/${tripId}`)
    return people(grace)
  }
  for (let trips = 0; trips < 2; trips += 1) await expect(await names()).toHaveText(['You', 'Ada'])

  await ada.goto('/')
  await changeButton(ada).click()
  await expect(input(ada)).toHaveValue('Ada')
  await expect(input(ada)).toHaveAccessibleDescription(
    `It is the same on all your trips. Leave it empty to be shown as ${nameIn(email)}.`,
  )
  await input(ada).fill(' ')
  await saveButton(ada).click()

  await expect(nameNow(ada)).toHaveText(`Others see you as ${nameIn(email)}`)
  await expect(await names()).toHaveText(['You', nameIn(email)])
})

test('someone changes their name with the keyboard', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.goto('/')

  await changeButton(ada).focus()
  await ada.keyboard.press('Enter')
  await expect(input(ada)).toBeFocused()
  await ada.keyboard.type('שרה 2')
  await ada.keyboard.press('Enter')

  await expect(changeButton(ada)).toBeFocused()
  await expect(changeButton(ada)).toHaveAccessibleDescription('Others see you as שרה 2')
  await ada.keyboard.press('Enter')
  await ada.keyboard.type('Sarah')
  await ada.keyboard.press('Tab')
  await ada.keyboard.press('Tab')
  await ada.keyboard.press('Enter')
  await expect(nameNow(ada)).toHaveText('Others see you as שרה 2')
})

test('someone changes their name by touch on a phone', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail(), PHONE)
  await ada.goto('/')
  const width = 'document.documentElement.scrollWidth - innerWidth'
  await expect(nameNow(ada)).toBeVisible()
  expect(await ada.evaluate(width)).toBe(0)

  await changeButton(ada).tap()
  expect(await ada.evaluate(width)).toBe(0)
  await input(ada).fill('W'.repeat(40))
  await saveButton(ada).tap()

  await expect(nameNow(ada)).toHaveText(`Others see you as ${'W'.repeat(40)}`)
  await expect(changeButton(ada)).toBeInViewport({ ratio: 1 })
  expect(await ada.evaluate(width)).toBe(0)
})

test('the board says what is wrong with a name and keeps it', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.goto('/')
  await changeButton(ada).click()
  const problem = ada.getByRole('alert')
  for (const [typed, text] of [
    ['x'.repeat(41), 'at most 40 characters'],
    ['Ada\u202eecalevoL', 'hidden characters'],
    ['Ada\tLovelace', 'hidden characters'],
    ['\u200b', 'nothing that others could see'],
    ['\u3164', 'nothing that others could see'],
  ] as const) {
    await input(ada).fill(typed)
    await saveButton(ada).click()
    await expect(problem).toContainText(text)
    await expect(input(ada)).toHaveValue(typed)
  }

  // Forty characters, although JavaScript counts eighty.
  await input(ada).fill('𞤀'.repeat(40))
  await saveButton(ada).click()

  await expect(nameNow(ada)).toHaveText(`Others see you as ${'𞤀'.repeat(40)}`)
})

test('without a connection the board says so, keeps what was typed and shows the last names', async ({
  browser,
  server,
}) => {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const grace = await openBrowser(browser, server, graceEmail)
  await chooseElsewhere(ada, 'Ada')
  await chooseElsewhere(grace, 'Grace')
  const link = await SyncLink.of(ada.context())
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await grace.goto(`/trips/${tripId}`)
  await addIdea(grace, 'Sintra')
  await voteButton(grace, 'yes', 'Sintra').click()
  await ada.goto(`/trips/${tripId}`)
  await expectVoter(ada, 'Grace')
  await ada.goto('/')
  await expect(nameNow(ada)).toHaveText('Others see you as Ada')
  await link.cut()
  await ada.context().route('**/api/**', (route) => route.abort())

  await ada.reload()
  await expect(nameNow(ada)).toHaveText('Others see you as Ada')
  await changeButton(ada).click()
  await input(ada).fill('Countess')
  await saveButton(ada).click()
  await expect(ada.getByText('Waypoint cannot be reached. Check your connection')).toBeVisible()
  await expect(input(ada)).toHaveValue('Countess')

  const offline = await ada.context().newPage()
  await offline.goto(`/trips/${tripId}`)
  await expect(connection(offline)).toHaveText('Offline')
  await expect(stopsInIdeas(offline)).toHaveText([/Sintra/])
  await expectVoter(offline, 'Grace')

  await ada.context().unroute('**/api/**')
  await saveButton(ada).click()
  await expect(nameNow(ada)).toHaveText('Others see you as Countess')
})

test('an expired session keeps what was typed until the user signs in again', async ({
  browser,
  server,
}) => {
  const email = newEmail()
  const ada = await openBrowser(browser, server, email)
  await ada.goto('/')
  await changeButton(ada).click()
  await input(ada).fill('Ada')
  await ada.context().clearCookies()

  await saveButton(ada).click()

  await expect(ada.getByText('Your sign-in has expired.')).toBeVisible()
  await ada.getByRole('button', { name: 'Sign in' }).click()
  await ada.getByRole('button', { name: 'Send code' }).click()
  await ada.getByLabel('Code').fill(await server.loggedCode(email))
  await ada.getByRole('button', { name: 'Sign in' }).click()
  await expect(ada.getByText('Your sign-in has expired.')).toHaveCount(0)
  await expect(input(ada)).toHaveValue('Ada')
  await saveButton(ada).click()
  await expect(nameNow(ada)).toHaveText('Others see you as Ada')
})

test('an answer from before the change does not bring the old name back', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  await chooseElsewhere(ada, 'Old')
  await ada.goto('/')
  await expect(nameNow(ada)).toHaveText('Others see you as Old')
  let release = () => {}
  const isReleased = new Promise<void>((resolve) => (release = resolve))
  let isHeld = false
  await ada.route(
    '**/api/me',
    async (route) => {
      const response = await route.fetch()
      isHeld = true
      await isReleased
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await ada.evaluate("void window.dispatchEvent(new Event('online'))")
  await expect.poll(() => isHeld).toBe(true)
  await choose(ada, 'New')
  const answered = ada.waitForResponse('**/api/me')

  release()

  await (await answered).finished()
  await expect(nameNow(ada)).toHaveText('Others see you as New')
  await ada.reload()
  await expect(nameNow(ada)).toHaveText('Others see you as New')
})

test('the owner tells two members with the same name apart', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const emails = [newEmail(), newEmail()]
  for (const email of emails) {
    const member = await openBrowser(browser, server, email)
    await chooseElsewhere(member, 'Sam')
    await server.addMember(tripId, email, 'editor')
  }
  await ada.goto(`/trips/${tripId}`)
  await ada.getByRole('button', { name: 'Share' }).click()

  for (const email of emails) {
    await expect(ada.getByLabel(`Role of Sam (${email})`)).toBeVisible()
    await ada.getByRole('button', { name: `Remove Sam (${email})` }).click()
    await expect(
      ada.getByRole('alertdialog', { name: `Remove Sam (${email})?`, exact: true }),
    ).toBeVisible()
    await ada.keyboard.press('Escape')
  }
})

test('signing out deletes the names, and a tab that missed it cannot bring them back', async ({
  browser,
  server,
}) => {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const context = ada.context()
  await chooseElsewhere(await openBrowser(browser, server, graceEmail), 'Hopper')
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await ada.goto('/')
  await choose(ada, 'Lovelace')
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect.poll(async () => JSON.stringify(await readBrowser(ada))).toContain('Hopper')
  expect(JSON.stringify(await readBrowser(ada))).toContain('Lovelace')
  const { lone } = await openLoneTab(ada, tripId)
  await lone.getByRole('link', { name: 'Your trips' }).click()
  await changeButton(lone).click()
  await input(lone).fill('Countess')
  await ada.goto('/')

  await ada.getByRole('button', { name: 'Sign out' }).click()
  await expect(ada.getByRole('button', { name: 'Send code' })).toBeVisible()
  const joanEmail = newEmail()
  await signIn(context, server, await server.createUser(joanEmail))
  await ada.reload()
  await expect(nameNow(ada)).toHaveText(`Others see you as ${nameIn(joanEmail)}`)
  await saveButton(lone).click()

  // It finds out now, and has not given the name to whoever is there.
  await expect(nameNow(lone)).toHaveText(`Others see you as ${nameIn(joanEmail)}`)
  const left = JSON.stringify(await readBrowser(ada))
  for (const trace of ['Lovelace', 'Hopper', 'Countess', adaEmail])
    expect(left).not.toContain(trace)
  await ada.reload()
  await expect(nameNow(ada)).toHaveText(`Others see you as ${nameIn(joanEmail)}`)
})
