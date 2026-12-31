import { randomUUID } from 'node:crypto'
import type { Browser, Page, WebSocketRoute } from '@playwright/test'
import { expect, test } from './test.ts'
import type { RunningServer } from './server.ts'

/** A new browser in which this person is signed in. */
async function openBrowser(browser: Browser, server: RunningServer, email: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: server.url })
  const session = await server.createUser(email)
  await context.addCookies([{ name: 'waypoint_session', value: session, url: server.url }])
  return context.newPage()
}

async function createTrip(page: Page): Promise<string> {
  const response = await page.request.post('/api/trips', {
    data: {
      name: 'Lisbon with friends',
      destination: 'Lisbon',
      start_date: '2027-05-01',
      day_count: 3,
    },
  })
  const { id } = (await response.json()) as { id: string }
  return id
}

const newEmail = () => `${randomUUID()}@example.com`

const day = (page: Page, number: number) => page.getByRole('region', { name: `Day ${number}` })

async function addStop(page: Page, dayNumber: number, name: string) {
  const input = page.getByLabel(`New stop on day ${dayNumber}`)
  await input.fill(name)
  await input.press('Enter')
}

test('two members see each other add stops', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')

  for (const page of [ada, grace]) {
    await page.goto('/')
    await page.getByRole('link', { name: 'Lisbon with friends' }).click()
    await expect(page.getByRole('region')).toHaveCount(3)
    await expect(day(page, 1)).toContainText('Sat, May 1')
    await expect(day(page, 3)).toContainText('Mon, May 3')
  }

  await addStop(ada, 1, 'Belém Tower')
  await expect(day(grace, 1).getByRole('listitem')).toHaveText(['Belém Tower'])
  await addStop(grace, 1, 'Time Out Market')
  await addStop(grace, 2, 'Sintra')

  for (const page of [ada, grace]) {
    await expect(day(page, 1).getByRole('listitem')).toHaveText(['Belém Tower', 'Time Out Market'])
    await expect(day(page, 2).getByRole('listitem')).toHaveText(['Sintra'])
  }
  await ada.reload()
  await expect(day(ada, 1).getByRole('listitem')).toHaveText(['Belém Tower', 'Time Out Market'])
})

test('a change shows on its own board before the server answers', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const held: string[] = []
  await ada.routeWebSocket('**/api/sync', (socket) => {
    const upstream = socket.connectToServer()
    socket.onMessage((message) => {
      const text = message.toString()
      if (text.includes('"type":"ops"')) held.push(text)
      else upstream.send(message)
    })
  })
  const otherTab = await ada.context().newPage()
  await otherTab.goto(`/trips/${tripId}`)
  await ada.goto(`/trips/${tripId}`)

  await addStop(ada, 2, 'Alfama')

  await expect(day(ada, 2).getByRole('listitem')).toHaveText(['Alfama'])
  expect(held).toHaveLength(1)
  await expect(day(otherTab, 2)).toBeVisible()
  await expect(day(otherTab, 2).getByRole('listitem')).toHaveCount(0)
})

test('changes made while the connection is lost arrive afterwards', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  let isDown = false
  const sockets: WebSocketRoute[] = []
  await ada.routeWebSocket('**/api/sync', async (socket) => {
    if (isDown) return socket.close()
    socket.connectToServer()
    sockets.push(socket)
  })
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Before')

  isDown = true
  await sockets[0]?.close()
  await expect(ada.getByRole('alert')).toContainText('Connection lost')
  await addStop(ada, 1, 'Meanwhile')
  isDown = false

  await expect(ada.getByRole('alert')).toHaveCount(0)
  const other = await ada.context().newPage()
  await other.goto(`/trips/${tripId}`)
  await expect(day(other, 1).getByRole('listitem')).toHaveText(['Before', 'Meanwhile'])
})

test('a change that is not accepted disappears, and the board says so', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const viewerEmail = newEmail()
  const viewer = await openBrowser(browser, server, viewerEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, viewerEmail, 'viewer')
  await ada.goto(`/trips/${tripId}`)
  await viewer.goto(`/trips/${tripId}`)

  await addStop(viewer, 1, 'Not allowed')

  await expect(viewer.getByRole('alert').filter({ hasText: 'not accepted' })).toBeVisible()
  await expect(viewer.getByText('Not allowed')).toHaveCount(0)
  await addStop(ada, 1, 'Allowed')
  await expect(day(viewer, 1).getByRole('listitem')).toHaveText(['Allowed'])
})

test('someone who is not a member cannot open the trip', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const eve = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)

  await eve.goto(`/trips/${tripId}`)

  await expect(eve.getByRole('alert')).toContainText('you are not a member of it')
  await expect(eve.getByRole('region')).toHaveCount(0)
})

test('a trip opened without a session is shown after signing in', async ({ page, server }) => {
  const email = newEmail()
  const session = await server.createUser(email)
  const cookie = { name: 'waypoint_session', value: session, url: server.url }
  await page.context().addCookies([cookie])
  const tripId = await createTrip(page)
  await page.context().clearCookies()

  await page.goto(`/trips/${tripId}`)
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Code').fill(await server.loggedCode(email))
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(day(page, 1)).toBeVisible()
})
