import type { WebSocketRoute } from '@playwright/test'
import { replicaOf, SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { addStop, changeRole, connection, createTrip, day, newEmail, openBrowser } from './trips.ts'

test('two members see each other add stops', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')

  for (const page of [ada, grace]) {
    await page.goto('/')
    await page.getByRole('link', { name: 'Lisbon with friends' }).click()
    await expect(page.getByRole('region', { name: /^Day / })).toHaveCount(3)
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
  const email = newEmail()
  const ada = await openBrowser(browser, server, email)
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
  const elsewhere = await openBrowser(browser, server, email)
  await elsewhere.goto(`/trips/${tripId}`)
  await ada.goto(`/trips/${tripId}`)

  await addStop(ada, 2, 'Alfama')

  await expect(day(ada, 2).getByRole('listitem')).toHaveText(['Alfama'])
  expect(held).toHaveLength(1)
  await expect(day(elsewhere, 2)).toBeVisible()
  await expect(day(elsewhere, 2).getByRole('listitem')).toHaveCount(0)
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
  await expect(ada.getByRole('alert').filter({ hasText: 'You are offline' })).toBeVisible()
  await addStop(ada, 1, 'Meanwhile')
  isDown = false

  await expect(connection(ada)).toHaveText('Online')
  const other = await ada.context().newPage()
  await other.goto(`/trips/${tripId}`)
  await expect(day(other, 1).getByRole('listitem')).toHaveText(['Before', 'Meanwhile'])
})

test('a change that is not accepted disappears, and the board says so', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await ada.goto(`/trips/${tripId}`)
  const link = await SyncLink.of(grace.context())
  await grace.goto(`/trips/${tripId}`)
  await expect(connection(grace)).toHaveText('Online')
  // Grace makes a change before hearing that they no longer may.
  link.losesRoles = true
  await changeRole(ada, tripId, graceEmail, 'viewer')

  await addStop(grace, 1, 'Not allowed')

  await expect(grace.getByRole('alert').filter({ hasText: 'not accepted' })).toBeVisible()
  await expect(day(grace, 1).getByText('Not allowed')).toHaveCount(0)
  await expect(grace.getByText('Added Not allowed to Day 1')).toBeVisible()
  await expect(grace.getByLabel('New stop on day 1')).toHaveCount(0)
  await addStop(ada, 1, 'Allowed')
  await expect(day(grace, 1).getByRole('listitem')).toHaveText(['Allowed'])

  const retired = replicaOf(link.sent()[0])
  link.clear()
  await changeRole(ada, tripId, graceEmail, 'editor')
  await grace.reload()
  await addStop(grace, 1, 'Allowed again')
  await expect(day(ada, 1).getByRole('listitem')).toHaveText(['Allowed', 'Allowed again'])
  expect(replicaOf(link.sent()[0])).not.toBe(retired)
})

test('a change that got lost on the way arrives without reconnecting', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  await ada.goto(`/trips/${tripId}`)
  const viewer = newEmail()
  const other = await openBrowser(browser, server, viewer)
  await server.addMember(tripId, viewer, 'viewer')
  const link = await SyncLink.of(other.context())
  await other.goto(`/trips/${tripId}`)
  await expect(connection(other)).toHaveText('Online')
  link.losesNextOperations = true

  await addStop(ada, 1, 'Belém Tower')

  await expect(day(other, 1).getByRole('listitem')).toHaveText(['Belém Tower'])
  expect(link.losesNextOperations).toBe(false)
  expect(link.catchUpCount()).toBe(1)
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
