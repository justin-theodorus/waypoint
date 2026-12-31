import { randomUUID } from 'node:crypto'
import type { Browser, BrowserContextOptions, Page } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { expect } from './test.ts'

/** A new browser in which this person is signed in. */
export async function openBrowser(
  browser: Browser,
  server: RunningServer,
  email: string,
  options: BrowserContextOptions = {},
): Promise<Page> {
  const context = await browser.newContext({ baseURL: server.url, ...options })
  const session = await server.createUser(email)
  await context.addCookies([{ name: 'waypoint_session', value: session, url: server.url }])
  return context.newPage()
}

export async function createTrip(page: Page): Promise<string> {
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

export const newEmail = () => `${randomUUID()}@example.com`

export const day = (page: Page, number: number) =>
  page.getByRole('region', { name: `Day ${number}` })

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
