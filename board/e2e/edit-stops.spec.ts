import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { operationToJson, Replica } from '@waypoint/core'
import { expect, test } from './test.ts'
import {
  addStop,
  createTrip,
  day,
  editor,
  newEmail,
  openBrowser,
  openSharedTrip,
  openStop,
  save,
  stopsOn,
} from './trips.ts'

test('the details of a stop are edited, and others see them', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Tower')

  await openStop(ada, 'Tower')
  await ada.getByLabel('Name').fill('Belém Tower')
  await ada.getByLabel('Time').fill('09:15')
  await ada.getByLabel('Notes').fill('Closed on Mondays')
  await ada.getByLabel('Link').fill('  Example.com/tower ')
  await save(ada)

  await expect(editor(ada)).toHaveCount(0)
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toContainText(['Belém Tower'])
    await expect(stopsOn(page, 1)).toContainText(['09:15'])
    await expect(stopsOn(page, 1)).toContainText(['Closed on Mondays'])
    const link = day(page, 1).getByRole('link')
    await expect(link).toHaveAttribute('href', 'https://Example.com/tower')
  }

  await openStop(grace, 'Belém Tower')
  await grace.getByLabel('Notes').fill('')
  await grace.getByLabel('Time').fill('')
  await grace.getByLabel('Link').fill('')
  await save(grace)
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower'])
})

test("someone else's change shows while a different field is being typed", async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await openStop(ada, 'Belém Tower')
  await ada.getByLabel('Notes').pressSequentially('Buy tickets ')

  await openStop(grace, 'Belém Tower')
  await grace.getByLabel('Time').fill('10:30')
  await save(grace)

  await expect(ada.getByLabel('Time')).toHaveValue('10:30')
  await expect(ada.getByLabel('Notes')).toBeFocused()
  await ada.keyboard.type('online')
  await expect(ada.getByLabel('Notes')).toHaveValue('Buy tickets online')
  await save(ada)
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toContainText(['10:30'])
    await expect(stopsOn(page, 1)).toContainText(['Buy tickets online'])
  }
})

test('a link that is not a web address is explained and not saved', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await openStop(ada, 'Belém Tower')

  for (const text of ['javascript:alert(1)', 'mailto:ada@example.com', 'see the email']) {
    await ada.getByLabel('Link').fill(text)
    await save(ada)
    await expect(editor(ada).getByText('Enter a web address')).toBeVisible()
  }
  await ada.getByLabel('Link').fill('HTTP://example.com')
  await save(ada)

  await expect(day(ada, 1).getByRole('link')).toHaveAttribute('href', 'http://example.com')
})

test('the editor stays open with what was typed when it cannot be saved', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await openStop(ada, 'Belém Tower')
  await ada.getByLabel('Notes').fill('Closed on Mondays')
  // As when the disk is full. Text, because these tests are not compiled for a browser.
  await ada.evaluate(`{
    const { add } = IDBObjectStore.prototype
    IDBObjectStore.prototype.add = function () {
      IDBObjectStore.prototype.add = add
      throw new DOMException('no space left', 'QuotaExceededError')
    }
  }`)

  await save(ada)
  await expect(editor(ada).getByRole('alert')).toContainText('could not be saved')
  await expect(ada.getByLabel('Notes')).toHaveValue('Closed on Mondays')
  await save(ada)

  await expect(editor(ada)).toHaveCount(0)
  await expect(stopsOn(grace, 1)).toContainText(['Closed on Mondays'])
})

test('undo after a delete restores the stop with its details', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'First')
  await addStop(ada, 1, 'Second')
  await addStop(ada, 1, 'Third')
  await openStop(ada, 'Second')
  await ada.getByLabel('Notes').fill('Keep these')
  await save(ada)

  await openStop(ada, 'Second')
  await editor(ada).getByRole('button', { name: 'Delete stop' }).click()
  await expect(stopsOn(ada, 1)).toHaveText(['First', 'Third'])
  await expect(stopsOn(grace, 1)).toHaveText(['First', 'Third'])
  await expect(ada.getByRole('status').filter({ hasText: 'Second' })).toBeVisible()

  await expect(ada.getByRole('button', { name: 'Undo' })).toBeFocused()
  await ada.keyboard.press('Enter')
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toContainText(['First', 'Second', 'Third'])
    await expect(stopsOn(page, 1).nth(1)).toContainText('Keep these')
  }
  await expect(ada.getByRole('button', { name: 'Undo' })).toHaveCount(0)
})

test('closing the editor gives the focus back to the stop', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  for (const name of ['First', 'Second']) await addStop(ada, 1, name)
  const second = ada.getByRole('button', { name: 'Second', exact: true })
  await openStop(ada, 'Second')
  await ada.keyboard.press('Escape')
  await expect(second).toBeFocused()

  // Also while an Undo button for another stop is showing.
  await openStop(ada, 'First')
  await editor(ada).getByRole('button', { name: 'Delete stop' }).click()
  await expect(ada.getByRole('button', { name: 'Undo' })).toBeFocused()
  await openStop(ada, 'Second')
  await save(ada)
  await expect(second).toBeFocused()
})

test('a card shows the site that a link leads to', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Hotel')
  await openStop(ada, 'Hotel')
  await ada.getByLabel('Link').fill('https://www.booking.com:hotel@example.com/lisbon')
  await save(ada)
  await expect(editor(ada).getByText('Enter a web address')).toBeVisible()
  await ada.getByLabel('Link').fill('example.com/www.booking.com')
  await save(ada)
  await expect(day(grace, 1).getByRole('link')).toHaveText('example.com')
})

test('a stop that someone deletes while it is edited can be restored', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await openStop(ada, 'Belém Tower')
  await ada.getByLabel('Notes').fill('Half written')

  await openStop(grace, 'Belém Tower')
  await editor(grace).getByRole('button', { name: 'Delete stop' }).click()

  await expect(ada.getByRole('alert').filter({ hasText: 'deleted this stop' })).toBeVisible()
  await expect(editor(ada).getByRole('button', { name: 'Save' })).toBeDisabled()
  await editor(ada).getByRole('button', { name: 'Restore' }).click()
  await expect(ada.getByLabel('Notes')).toHaveValue('Half written')
  await save(ada)
  await expect(stopsOn(grace, 1)).toContainText(['Half written'])
})

test('the limit on notes is explained before it is reached', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'Belém Tower')
  await openStop(ada, 'Belém Tower')
  const notes = ada.getByLabel('Notes')
  await expect(notes).toHaveAccessibleDescription('Up to 5,000 characters.')

  await notes.fill('a'.repeat(4_998))
  await expect(notes).toHaveAccessibleDescription('2 of 5,000 characters left.')
  await notes.press('End')
  await notes.pressSequentially('bcd')

  await expect(notes).toHaveValue('a'.repeat(4_998) + 'bc')
  await expect(notes).toHaveAccessibleDescription(/reached the limit of 5,000 characters/)
  await save(ada)
  await expect(editor(ada)).toHaveCount(0)
})

test('the limit on stops is explained before it is reached', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Belém Tower')
  await expect(ada.getByText('of 500 stops')).toHaveCount(0)
  await fillIdeas(ada, tripId, 498)

  await expect(ada.getByText('This trip has 499 of 500 stops.')).toBeVisible()
  await addStop(ada, 1, 'The last one')

  await expect(ada.getByText('This trip has 500 stops, and that is the limit.')).toBeVisible()
  await expect(ada.getByLabel('New stop on day 1')).toBeDisabled()
  await expect(ada.getByRole('button', { name: 'Add stop to day 1' })).toBeDisabled()
  await openStop(ada, 'The last one')
  await editor(ada).getByRole('button', { name: 'Delete stop' }).click()
  await expect(ada.getByRole('button', { name: 'Undo' })).toBeEnabled()
  await addStop(ada, 1, 'Another last one')
  await expect(ada.getByRole('button', { name: 'Undo' })).toBeDisabled()
})

/** Add stops from another replica of the same user, faster than by hand. */
async function fillIdeas(page: Page, tripId: string, count: number) {
  const { id: userId } = (await (await page.request.get('/api/me')).json()) as { id: string }
  const replica = new Replica(randomUUID().replaceAll('-', ''), userId)
  const operations = Array.from({ length: count }, () =>
    operationToJson(replica.addStop({ day: null, after: null, nowMs: Date.now() })),
  )
  const messages = Array.from({ length: Math.ceil(count / 100) }, (_, index) =>
    JSON.stringify({ type: 'ops', ops: operations.slice(index * 100, (index + 1) * 100) }),
  )
  const hello = { type: 'hello', trip_id: tripId, version_vector: {}, format_version: 1 }
  await page.evaluate(
    ([url, first, rest]) => {
      const socket = new WebSocket(url)
      socket.addEventListener('open', () => socket.send(first))
      socket.addEventListener('message', (event) => {
        if (String(event.data).includes('"catchup"')) rest.forEach((each) => socket.send(each))
      })
    },
    [`${socketOrigin(page)}/api/sync`, JSON.stringify(hello), messages] as const,
  )
}

const socketOrigin = (page: Page) => new URL(page.url()).origin.replace(/^http/, 'ws')
