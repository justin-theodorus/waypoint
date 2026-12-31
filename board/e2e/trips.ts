import { randomUUID } from 'node:crypto'
import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { expect } from './test.ts'

const SESSION_DAYS = 90

/** A new browser in which this person is signed in. */
export async function openBrowser(
  browser: Browser,
  server: RunningServer,
  email: string,
  options: BrowserContextOptions = {},
): Promise<Page> {
  const context = await browser.newContext({ baseURL: server.url, ...options })
  await signIn(context, server, await server.createUser(email))
  return context.newPage()
}

/** Replace whoever is signed in. The cookie lasts after the browser is closed. */
export async function signIn(context: BrowserContext, server: RunningServer, session: string) {
  const expires = Date.now() / 1_000 + SESSION_DAYS * 24 * 60 * 60
  await context.addCookies([{ name: 'waypoint_session', value: session, url: server.url, expires }])
}

export async function createTrip(page: Page, name = 'Lisbon with friends'): Promise<string> {
  const response = await page.request.post('/api/trips', {
    data: { name, destination: 'Lisbon', start_date: '2027-05-01', day_count: 3 },
  })
  const { id } = (await response.json()) as { id: string }
  return id
}

/** Give a member another role, as the owner. */
export async function changeRole(
  owner: Page,
  tripId: string,
  email: string,
  role: 'editor' | 'viewer',
) {
  const members = `/api/trips/${tripId}/members`
  const listed = (await (await owner.request.get(members)).json()) as {
    id: string
    email: string
  }[]
  const member = listed.find((each) => each.email === email)
  const response = await owner.request.patch(`${members}/${member?.id}`, { data: { role } })
  expect(response.ok()).toBe(true)
}

export const newEmail = () => `${randomUUID()}@example.com`

export const day = (page: Page, number: number) =>
  page.getByRole('region', { name: `Day ${number}` })

/** Says whether the board is online, offline or syncing. */
export const connection = (page: Page) => page.getByRole('status', { name: 'Connection' })

export async function addStop(page: Page, dayNumber: number, name: string) {
  const input = page.getByLabel(`New stop on day ${dayNumber}`)
  await input.fill(name)
  await input.press('Enter')
}

/** Two editors who both have the same new trip open. */
export async function openSharedTrip(
  browser: Browser,
  server: RunningServer,
): Promise<[Page, Page]> {
  const first = await openBrowser(browser, server, newEmail())
  const secondEmail = newEmail()
  const second = await openBrowser(browser, server, secondEmail)
  const tripId = await createTrip(first)
  await server.addMember(tripId, secondEmail, 'editor')
  for (const page of [first, second]) {
    await page.goto(`/trips/${tripId}`)
    await expect(day(page, 1)).toBeVisible()
  }
  return [first, second]
}

/** The stops on a day, in order. Their text is the name, followed by any details. */
export const stopsOn = (page: Page, dayNumber: number) => day(page, dayNumber).getByRole('listitem')

/** What a stop is moved by. */
export const handle = (page: Page, name: string) =>
  page.getByRole('button', { name: `Move ${name}`, exact: true })

/** Pick up a stop, press these arrow keys and drop it. */
export async function moveStop(page: Page, name: string, ...arrows: string[]) {
  await handle(page, name).focus()
  for (const key of ['Space', ...arrows, 'Space']) await page.keyboard.press(key)
}

export const editor = (page: Page) => page.getByRole('dialog')

export async function openStop(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).click()
  await expect(editor(page)).toBeVisible()
}

export async function save(page: Page) {
  await editor(page).getByRole('button', { name: 'Save' }).click()
}

/** Delete a stop, and wait until it is gone and Undo has the focus. */
export async function deleteStop(page: Page, name: string) {
  await openStop(page, name)
  await editor(page).getByRole('button', { name: 'Delete stop' }).click()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeFocused()
}
