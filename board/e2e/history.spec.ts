import type { Browser, Page } from '@playwright/test'
import { changeSavedCopy } from './saved-copy.ts'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addIdea,
  addStop,
  changeRole,
  connection,
  createTrip,
  day,
  deleteDay,
  deleteStop,
  editor,
  ideas,
  memberUrl,
  moveStop,
  newEmail,
  openBrowser,
  openSharedTrip,
  openStop,
  save,
  stopsInIdeas,
  stopsOn,
  voteButton,
} from './trips.ts'

const history = (page: Page) => page.getByRole('region', { name: 'History' })
/** What happened, newest first. */
const entries = (page: Page) => history(page).getByRole('listitem')
const entry = (page: Page, text: string | RegExp) => entries(page).filter({ hasText: text })
const older = (page: Page) => history(page).getByRole('button', { name: 'Load older changes' })

/** What others call whoever is signed in here. */
async function nameOf(page: Page): Promise<string> {
  const { email } = (await (await page.request.get('/api/me')).json()) as { email: string }
  return email.split('@')[0] ?? ''
}

const showHistory = (page: Page) => page.getByRole('tab', { name: 'History' }).click()
const showPlan = (page: Page) => page.getByRole('tab', { name: 'Plan' }).click()

async function setDetail(page: Page, stop: string, label: string, value: string) {
  await openStop(page, stop)
  await editor(page).getByLabel(label).fill(value)
  await save(page)
  await expect(editor(page)).toHaveCount(0)
}

const setNotes = (page: Page, stop: string, notes: string) => setDetail(page, stop, 'Notes', notes)

/** An owner and a viewer who both have the same new trip open. */
async function openTripWithViewer(browser: Browser, server: RunningServer): Promise<[Page, Page]> {
  const owner = await openBrowser(browser, server, newEmail())
  const viewerEmail = newEmail()
  const viewer = await openBrowser(browser, server, viewerEmail)
  const tripId = await createTrip(owner)
  await server.addMember(tripId, viewerEmail, 'viewer')
  for (const page of [owner, viewer]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  return [owner, viewer]
}

test('notes that two people changed offline can both be recovered', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await expect(stopsOn(grace, 1)).toHaveText(['Belém Tower'])
  await expect(connection(ada)).toHaveText('Online')

  for (const page of [ada, grace]) {
    await page.context().setOffline(true)
    await expect(connection(page)).toHaveText('Offline')
  }
  await setNotes(ada, 'Belém Tower', 'Bring cash')
  await setNotes(grace, 'Belém Tower', 'Buy tickets online')
  // Ada's arrive last, but were made first, so they never win.
  for (const page of [grace, ada]) {
    await page.context().setOffline(false)
    await expect(connection(page)).toHaveText('Online')
  }
  for (const page of [ada, grace]) await expect(stopsOn(page, 1)).toContainText(['Buy tickets'])

  await showHistory(ada)
  const superseded = entries(ada).nth(1)
  await expect(entries(ada).first()).toContainText('Buy tickets online')
  await expect(entries(ada).first().getByRole('button')).toHaveCount(0)
  await expect(superseded).toContainText('You changed the notes of Belém Tower')
  await expect(superseded).toContainText(/Bring cash.* replaced this.*Buy tickets online/)
  await superseded.getByRole('button', { name: 'Restore the notes of Belém Tower' }).click()

  // The restore is a change like any other, and is in history too.
  await expect(entries(ada).first()).toContainText('You changed the notes of Belém Tower')
  await expect(entries(ada).first()).toContainText('Bring cash')
  await expect(entries(ada).nth(1)).toContainText(/Buy tickets online.*You replaced this/)
  await expect(entries(ada).nth(2).getByRole('button')).toHaveCount(0)
  await expect(stopsOn(grace, 1)).toContainText(['Bring cash'])

  await showHistory(grace)
  await entries(grace)
    .nth(1)
    .getByRole('button', { name: /^Restore/ })
    .click()
  await expect(entries(ada).first()).toContainText('Buy tickets online')
  await showPlan(ada)
  await expect(stopsOn(ada, 1)).toContainText(['Buy tickets online'])
})

test('a restored stop has the changes that others made after it was deleted', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await expect(stopsOn(grace, 1)).toHaveText(['Belém Tower'])
  await grace.context().setOffline(true)
  await expect(connection(grace)).toHaveText('Offline')
  await deleteStop(ada, 'Belém Tower')
  await expect(connection(ada)).toHaveText('Online')
  await setDetail(grace, 'Belém Tower', 'Name', 'Torre de Belém')
  await setNotes(grace, 'Torre de Belém', 'Closed on Mondays')
  await moveStop(grace, 'Torre de Belém', 'ArrowRight')
  await expect(stopsOn(grace, 2)).toContainText(['Torre de Belém'])
  await grace.context().setOffline(false)
  await expect(connection(grace)).toHaveText('Online')
  await expect(day(grace, 1).getByRole('listitem')).toHaveCount(0)
  await expect(stopsOn(grace, 2)).toHaveCount(0)

  await showHistory(ada)
  await expect(entry(ada, 'changed the notes of Torre de Belém (deleted)')).toContainText(
    'Closed on Mondays',
  )
  const deletion = entry(ada, 'You deleted Torre de Belém')
  await deletion.getByRole('button', { name: 'Restore Torre de Belém' }).click()

  await expect(entries(ada).first()).toContainText('You restored Torre de Belém')
  await expect(deletion).toBeFocused()
  await expect(deletion.getByRole('button')).toHaveCount(0)
  await expect(stopsOn(grace, 2)).toContainText([/Torre de Belém.*Closed on Mondays/])
})

test('any deleted day can be restored, not only the last one', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await addStop(ada, 2, 'Sintra')
  await deleteDay(ada, 1)
  await expect(stopsInIdeas(ada)).toHaveText(['Belém Tower'])
  await deleteDay(ada, 1)
  await expect(stopsInIdeas(ada)).toHaveText(['Belém Tower', 'Sintra'])

  await showHistory(ada)
  const deletions = entry(ada, 'You deleted a day')
  await expect(deletions).toHaveCount(2)
  await expect(deletions.nth(0)).toContainText('Its stops are in Ideas: Sintra')
  await expect(deletions.nth(1)).toContainText('Its stops are in Ideas: Belém Tower')
  await deletions.nth(1).getByRole('button', { name: 'Restore the day' }).click()

  await expect(entries(ada).first()).toContainText('You restored a deleted day, now Day 1')
  await expect(entry(ada, 'You added 3 days')).toBeVisible()
  await expect(deletions.nth(1).getByRole('button')).toHaveCount(0)
  await expect(deletions.nth(0).getByRole('button')).toHaveCount(1)
  await expect(stopsOn(grace, 1)).toHaveText(['Belém Tower'])
  await expect(stopsInIdeas(grace)).toHaveText(['Sintra'])
})

test('details of the trip can be restored, with a time for every change', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await ada.getByRole('button', { name: 'Edit trip' }).click()
  await editor(ada).getByLabel('Destination').fill('Porto')
  await editor(ada).getByLabel('Start date').fill('2027-06-01')
  await save(ada)
  const name = await nameOf(ada)

  await showHistory(grace)
  await expect(entries(grace)).toHaveText([
    new RegExp(`${name} changed the start date.*Jun 1, 2027`),
    new RegExp(`${name} changed the destination.*Porto`),
    new RegExp(`${name} added 3 days`),
    new RegExp(`${name} changed the start date.*May 1, 2027.*${name} replaced this.*Jun 1, 2027`),
    new RegExp(`${name} changed the destination.*Lisbon.*${name} replaced this.*Porto`),
    new RegExp(`${name} changed the name of the trip.*Lisbon with friends`),
  ])
  const thisYear = String(new Date().getFullYear())
  for (const time of await entries(grace).locator('time').allTextContents()) {
    expect(time).toContain(thisYear)
  }
  await entry(grace, /changed the destination.*Lisbon/)
    .getByRole('button', { name: 'Restore the destination' })
    .click()
  await entry(grace, /changed the start date.*May 1/)
    .getByRole('button', { name: 'Restore the start date' })
    .click()

  for (const page of [ada, grace]) {
    await expect(page.getByText('Lisbon, May 1 – 3, 2027')).toBeVisible()
  }
})

test('older changes are loaded on request', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await server.addLongHistory(tripId, graceEmail, 'Last name')
  for (const page of [ada, grace]) await page.goto(`/trips/${tripId}`)
  await showHistory(ada)
  await expect(entries(ada).first()).toContainText('Last name')
  await expect(entry(ada, /changed the name/)).toHaveCount(50)

  await older(ada).click()

  await expect(entry(ada, /changed the name/)).toHaveCount(100)
  await expect(entries(ada).nth(99)).toContainText(/Name 401.*replaced this.*Name 402/)
  // A new change leaves what was loaded before.
  await addStop(grace, 2, 'Sintra')
  await expect(entries(ada).first()).toContainText(`${await nameOf(grace)} added Sintra to Day 2`)
  await expect(entry(ada, /changed the name/)).toHaveCount(100)
})

test('days added together are not counted before all are loaded', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada, 'Long trip', 60)
  await ada.goto(`/trips/${tripId}`)
  await showHistory(ada)
  await expect(entries(ada)).toHaveText([/You added several days/])

  await older(ada).click()

  await expect(entries(ada).first()).toContainText('You added 60 days')
})

test('changes that arrive while history loads are asked for afterwards', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  const asked: string[] = []
  let release = () => {}
  const isReleased = new Promise<void>((resolve) => (release = resolve))
  await ada.route('**/history**', async (route) => {
    asked.push(new URL(route.request().url()).pathname.split('/history')[1] ?? '')
    if (asked.length === 1) await isReleased
    await route.continue()
  })
  await showHistory(ada)
  await expect.poll(() => asked).toEqual([''])
  await grace.getByRole('button', { name: 'Edit trip' }).click()
  await editor(grace).getByLabel('Destination').fill('Porto')
  await save(grace)
  await expect(ada.getByText('Porto, May 1 – 3, 2027')).toBeVisible()
  expect(asked).toHaveLength(1)

  release()

  await expect(entries(ada).first()).toContainText('Porto')
  await expect.poll(() => asked[1]).toBe('/missing')
})

test('a change that arrives late gets its place among those that are shown', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await showHistory(ada)
  await expect(entries(ada)).toHaveCount(4)
  await grace.context().setOffline(true)
  await expect(connection(grace)).toHaveText('Offline')
  await addStop(grace, 1, 'Sintra')
  await expect(stopsOn(grace, 1)).toHaveText(['Sintra'])
  await showPlan(ada)
  await addStop(ada, 1, 'Belém Tower')
  await showHistory(ada)
  await expect(entries(ada).first()).toContainText('You added Belém Tower')

  await grace.context().setOffline(false)

  await expect(entries(ada).nth(1)).toContainText(`${await nameOf(grace)} added Sintra to Day 1`)
  await expect(entries(ada).first()).toContainText('You added Belém Tower')
})

test('after many changes by others, history starts again from the newest', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await ada.goto(`/trips/${tripId}`)
  await showHistory(ada)
  await expect(entries(ada)).toHaveCount(4)
  await expect(older(ada)).toHaveCount(0)

  await server.addHistory(tripId, graceEmail, 'Sintra', 150)

  await expect(entries(ada).first()).toContainText('Sintra')
  await expect(entry(ada, /changed the name of Sintra/)).toHaveCount(50)
  // The first name is part of adding the stop.
  for (const count of [100, 149]) {
    await older(ada).click()
    await expect(entry(ada, /changed the name of Sintra/)).toHaveCount(count)
  }
  await older(ada).click()
  await expect(entry(ada, 'You added 3 days')).toBeVisible()
  await expect(older(ada)).toHaveCount(0)
})

test('restoring twice at once restores once', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await deleteStop(ada, 'Belém Tower')
  await showHistory(ada)

  await history(ada)
    .getByRole('button', { name: 'Restore Belém Tower' })
    .evaluate((button) => {
      button.dispatchEvent(new Event('click', { bubbles: true }))
      button.dispatchEvent(new Event('click', { bubbles: true }))
    })

  await expect(entry(ada, 'restored Belém Tower')).toHaveCount(1)
  await expect(connection(ada)).toHaveText('Online')
  await expect(ada.getByText('Your last change could not be saved')).toHaveCount(0)
})

test('the first name of a stop can be restored', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belem')
  await setDetail(ada, 'Belem', 'Name', 'Tower')

  await showHistory(ada)
  const added = entry(ada, 'You added Belem to Day 1')
  await expect(added).toContainText(/You replaced this.*Tower/)
  await added.getByRole('button', { name: 'Restore the name of Tower' }).click()

  await expect(entries(ada).first()).toContainText('You changed the name of Belem')
  await expect(added.getByRole('button')).toHaveCount(0)
  await expect(stopsOn(grace, 1)).toHaveText(['Belem'])
})

test('a full trip has no room for a deleted day', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada, 'Long trip', 60)
  await ada.goto(`/trips/${tripId}`)
  await deleteDay(ada, 1)
  await showHistory(ada)
  const restore = history(ada).getByRole('button', { name: 'Restore the day' })
  await expect(restore).toBeEnabled()

  await showPlan(ada)
  await ada.getByRole('button', { name: 'Add a day' }).click()
  await showHistory(ada)

  await expect(restore).toBeDisabled()
  await expect(
    history(ada).getByText('This trip has 60 days, and that is the limit.'),
  ).toBeVisible()
})

test('history that could not be loaded can be tried again', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await ada.route('**/history*', (route) => route.fulfill({ status: 500, body: '' }))
  await showHistory(ada)
  await expect(history(ada).getByText('Something went wrong. Try again.')).toBeVisible()
  await expect(entries(ada)).toHaveCount(0)
  await ada.unroute('**/history*')

  await history(ada).getByRole('button', { name: 'Retry' }).click()

  await expect(entries(ada).first()).toContainText('You added 3 days')
})

test('history says how long to wait when it was loaded too often', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  const path = `/api${new URL(ada.url()).pathname}/history`
  let answer = await ada.request.get(path)
  while (answer.ok()) answer = await ada.request.get(path)
  expect(answer.status()).toBe(429)

  await showHistory(ada)

  await expect(
    history(ada).getByText(
      /^You have loaded history very often\. Try again in \d+ (second|seconds)\.$/,
    ),
  ).toBeVisible()
  await expect(history(ada).getByRole('button', { name: 'Retry' })).toBeVisible()
  await showHistory(grace)
  await expect(entries(grace).first()).toContainText('added 3 days')
})

test('everything is there once nothing older is left', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await moveStop(ada, 'Belém Tower', 'ArrowRight')

  await showHistory(ada)

  await expect(entries(ada)).toHaveText([
    /You moved Belém Tower to Day 2/,
    /You added Belém Tower to Day 1/,
    /You added 3 days/,
    /You changed the start date/,
    /You changed the destination/,
    /You changed the name of the trip/,
  ])
  await expect(older(ada)).toHaveCount(0)
})

test('history says that it needs a connection', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  const needsConnection = history(ada).getByText('History needs a connection.')
  await ada.context().setOffline(true)
  await expect(connection(ada)).toHaveText('Offline')

  await showHistory(ada)

  await expect(needsConnection).toBeVisible()
  await expect(entries(ada)).toHaveCount(0)
  await addStop(grace, 1, 'Sintra')
  const added = `${await nameOf(grace)} added Sintra to Day 1`
  await expect(connection(grace)).toHaveText('Online')
  await ada.context().setOffline(false)
  await expect(entries(ada).first()).toContainText(added)
  await expect(needsConnection).toHaveCount(0)

  // What was loaded can still be read.
  await ada.context().setOffline(true)
  await expect(needsConnection).toBeVisible()
  await expect(entries(ada).first()).toContainText(added)
})

test('viewers can read history but not restore', async ({ browser, server }) => {
  const [ada, viewer] = await openTripWithViewer(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await setNotes(ada, 'Belém Tower', 'Bring cash')
  await setNotes(ada, 'Belém Tower', 'Buy tickets online')
  await deleteStop(ada, 'Belém Tower')
  await deleteDay(ada, 2)

  await showHistory(viewer)

  await expect(entries(viewer).first()).toContainText(`${await nameOf(ada)} deleted a day`)
  await expect(entry(viewer, /Bring cash/).first()).toBeVisible()
  await expect(entry(viewer, 'deleted Belém Tower')).toBeVisible()
  await expect(history(viewer).getByRole('button')).toHaveCount(0)
  await showHistory(ada)
  await expect(history(ada).getByRole('button', { name: /^Restore/ })).toHaveCount(2)
})

test('an editor who becomes a viewer can no longer restore', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  for (const page of [ada, grace]) await page.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Belém Tower')
  await deleteStop(ada, 'Belém Tower')
  await showHistory(grace)
  const restore = history(grace).getByRole('button', { name: 'Restore Belém Tower' })
  await expect(restore).toBeVisible()

  await changeRole(ada, tripId, graceEmail, 'viewer')

  await expect(restore).toHaveCount(0)
  await expect(entry(grace, 'deleted Belém Tower')).toBeVisible()
})

test('long notes are cut short until asked for', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await setNotes(ada, 'Belém Tower', `${'Bring cash. '.repeat(100)}The end.`)

  await showHistory(ada)
  const [change, value] = [entries(ada).first(), history(ada).getByText('The end.')]
  const showAll = change.getByRole('button', { name: 'Show all' })
  const height = async () => (await value.boundingBox())?.height ?? 0
  const shortHeight = await height()
  await showAll.click()

  expect(await height()).toBeGreaterThan(shortHeight)
  await change.getByRole('button', { name: 'Show less' }).click()
  await expect(showAll).toBeVisible()
  expect(await height()).toBe(shortHeight)
  await showPlan(ada)
  await expect(ideas(ada)).toBeVisible()
})

test('votes and Ideas are in history, without a way to restore them', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addIdea(ada, 'Sintra')
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(voteButton(grace, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  await voteButton(grace, 'no', 'Sintra').click()
  await voteButton(grace, 'no', 'Sintra').click()
  await expect(voteButton(grace, 'no', 'Sintra')).toHaveAttribute('aria-pressed', 'false')
  await moveStop(grace, 'Sintra', 'ArrowRight')
  await expect(stopsOn(ada, 1)).toHaveText(['Sintra'])
  const name = await nameOf(grace)

  await showHistory(ada)

  await expect(entries(ada)).toContainText([
    `${name} moved Sintra to Day 1`,
    `${name} took back the vote on Sintra`,
    `${name} voted no on Sintra`,
    `${name} voted yes on Sintra`,
    'You added Sintra to Ideas',
  ])
  await expect(history(ada).getByRole('button')).toHaveCount(0)
})

test('someone who was removed from the trip is a former member', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await grace.goto(`/trips/${tripId}`)
  await addStop(grace, 1, 'Sintra')
  await expect(connection(grace)).toHaveText('Online')
  await ada.request.delete(await memberUrl(ada, tripId, graceEmail))
  await ada.goto(`/trips/${tripId}`)

  await showHistory(ada)

  await expect(entries(ada).first()).toContainText('Former member added Sintra to Day 1')
  await expect(ada.getByText(graceEmail)).toHaveCount(0)
})

const showExpenses = (page: Page) => page.getByRole('tab', { name: 'Expenses' }).click()
const expense = (page: Page, name: string) =>
  page.getByRole('list', { name: 'All expenses' }).getByRole('button', { name, exact: true })

async function addTraveller(page: Page, name: string) {
  await page.getByLabel('New traveller').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('list', { name: 'All travellers' }).getByText(name)).toBeVisible()
}

async function addDinner(page: Page) {
  await page.getByRole('button', { name: 'Add an expense' }).click()
  await page.getByLabel('What was it for?').fill('Dinner')
  await page.getByLabel('Amount', { exact: true }).fill('10')
  await page.getByLabel('Currency').selectOption('EUR')
  await page.getByLabel('Paid by').selectOption('Kim')
  await save(page)
  await expect(editor(page)).toHaveCount(0)
}

test('an earlier version of an expense can be restored', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const page of [ada, grace]) await showExpenses(page)
  for (const name of ['Kim', 'Joan']) await addTraveller(ada, name)
  await addDinner(ada)
  await expense(grace, 'Dinner').click()
  await editor(grace).getByLabel('What was it for?').fill('Lunch')
  await editor(grace).getByLabel('Amount', { exact: true }).fill('12.50')
  await save(grace)
  await expect(expense(ada, 'Lunch')).toBeVisible()
  const name = await nameOf(grace)
  const split = 'paid by Kim, split equally between Kim and Joan'

  await showHistory(ada)
  const added = entry(ada, 'You added the expense Dinner')
  await expect(entries(ada).first()).toContainText(`${name} corrected the expense Lunch`)
  await expect(entries(ada).first()).toContainText(`Lunch: €12.50, ${split}`)
  await expect(added).toContainText(`€10.00, ${split}`)
  await expect(added).toContainText(`${name} replaced this`)
  await added.getByRole('button', { name: 'Restore an earlier version of Lunch' }).click()

  await expect(entries(ada).first()).toContainText('You corrected the expense Dinner')
  await expect(entries(ada).first()).toContainText(`Dinner: €10.00, ${split}`)
  await expect(added.getByRole('button')).toHaveCount(0)
  await expect(expense(grace, 'Dinner')).toBeVisible()
})

test('deleted expenses and travellers can be seen and restored', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const page of [ada, grace]) await showExpenses(page)
  for (const name of ['Kim', 'Joan']) await addTraveller(ada, name)
  await addDinner(ada)
  await expense(ada, 'Dinner').click()
  await editor(ada).getByRole('button', { name: 'Delete expense' }).click()
  await expect(expense(ada, 'Dinner')).toHaveCount(0)
  await ada.getByRole('button', { name: 'Joan', exact: true }).click()
  await editor(ada).getByRole('button', { name: 'Remove traveller' }).click()
  await expect(editor(ada)).toHaveCount(0)

  await showHistory(grace)
  const expenseDeletion = entry(grace, 'deleted the expense Dinner')
  const removal = entry(grace, 'removed Joan from the travellers')
  await expect(expenseDeletion).toContainText(
    '€10.00, paid by Kim, split equally between Kim and Joan (removed)',
  )
  await expenseDeletion.getByRole('button', { name: 'Restore Dinner' }).click()
  await expect(entries(grace).first()).toContainText('You restored the expense Dinner')
  await removal.getByRole('button', { name: 'Restore Joan' }).click()
  await expect(entries(grace).first()).toContainText('You restored Joan to the travellers')

  await expect(expense(ada, 'Dinner')).toBeVisible()
  await expect(
    ada.getByRole('list', { name: 'All travellers' }).getByText('Joan', { exact: true }),
  ).toBeVisible()
})

test('the earlier name and member of a traveller can be restored', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  const name = await nameOf(grace)
  await showExpenses(ada)
  await addTraveller(ada, 'Kim')
  for (const [from, label, value] of [
    ['Kim', 'Name', 'Joan'],
    ['Joan', 'Member', name],
    [`Joan`, 'Member', 'Not a member'],
  ] as const) {
    await ada.getByRole('button', { name: from, exact: true }).click()
    if (label === 'Name') await editor(ada).getByLabel(label).fill(value)
    else await editor(ada).getByLabel(label).selectOption(value)
    await save(ada)
    await expect(editor(ada)).toHaveCount(0)
  }

  await showHistory(ada)
  const linked = entry(ada, 'You linked Joan to a member')
  await expect(entries(ada).first()).toContainText('You unlinked Joan from a member')
  await expect(linked).toContainText(name)
  await linked.getByRole('button', { name: 'Restore the member of Joan' }).click()
  await expect(entries(ada).first()).toContainText('You linked Joan to a member')
  await entry(ada, 'You added the traveller Kim')
    .getByRole('button', { name: 'Restore the name of Joan' })
    .click()
  await expect(entries(ada).first()).toContainText('You changed the name of Kim')
})

test('the earlier location of a stop can be restored', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const link = await SyncLink.of(ada.context())
  const tripId = await createTrip(ada)
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Sintra')
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await changeSavedCopy(ada, tripId, (replica) => {
    const sintra = replica.trip().days[0]?.stops[0]?.id
    if (!sintra) throw new Error('the trip is not there')
    const nowMs = Date.now()
    replica.setStopLocation(sintra, { latitudeE6: 38_711_000, longitudeE6: -9_130_000 }, { nowMs })
    replica.setStopLocation(sintra, { latitudeE6: 38_790_000, longitudeE6: -9_390_000 }, { nowMs })
    replica.setStopLocation(sintra, null, { nowMs })
  })
  await ada.reload()
  link.restore()
  await expect(connection(ada)).toHaveText('Online')

  await showHistory(ada)
  await expect(entries(ada)).toContainText([
    'You removed the location of Sintra',
    /You changed the location of Sintra.*38.79, -9.39.*You removed this/,
    /You changed the location of Sintra.*38.711, -9.13.*You replaced this.*38.79, -9.39/,
  ])
  const first = entries(ada).nth(2)
  await first.getByRole('button', { name: 'Restore the location of Sintra' }).click()

  await expect(entries(ada).first()).toContainText(/changed the location of Sintra.*38.711, -9.13/)
  await expect(entry(ada, /38.711, -9.13/).getByRole('button')).toHaveCount(0)
})
