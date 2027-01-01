import { randomUUID } from 'node:crypto'
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  devices,
  type Page,
} from '@playwright/test'
import type { RunningServer } from './server.ts'
import { expect } from './test.ts'

const SESSION_DAYS = 90

const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15']
/** Options for openBrowser. */
export const PHONE = { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch }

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

export async function createTrip(
  page: Page,
  name = 'Lisbon with friends',
  dayCount = 3,
): Promise<string> {
  const response = await page.request.post('/api/trips', {
    data: { name, destination: 'Lisbon', start_date: '2027-05-01', day_count: dayCount },
  })
  const { id } = (await response.json()) as { id: string }
  return id
}

/** Where the owner changes or removes a member. */
export async function memberUrl(owner: Page, tripId: string, email: string): Promise<string> {
  const members = `/api/trips/${tripId}/members`
  const listed = (await (await owner.request.get(members)).json()) as {
    id: string
    email: string
  }[]
  const member = listed.find((each) => each.email === email)
  return `${members}/${member?.id}`
}

/** Give a member another role, as the owner. */
export async function changeRole(
  owner: Page,
  tripId: string,
  email: string,
  role: 'editor' | 'viewer',
) {
  const url = await memberUrl(owner, tripId, email)
  const response = await owner.request.patch(url, { data: { role } })
  expect(response.ok()).toBe(true)
}

export const newEmail = () => `${randomUUID()}@example.com`

/** What the others on a trip call someone with this address. */
export const nameIn = (email: string) => email.split('@')[0] ?? ''

export const day = (page: Page, number: number) =>
  page.getByRole('region', { name: `Day ${number}` })

export const voteButton = (page: Page, answer: 'yes' | 'no', stop: string) =>
  page.getByRole('button', { name: `Vote ${answer} on ${stop}`, exact: true })

/** Says whether the board is online, offline or syncing. */
export const connection = (page: Page) => page.getByRole('status', { name: 'Connection' })

export const addStop = (page: Page, dayNumber: number, name: string) =>
  addNamed(page, `New stop on day ${dayNumber}`, name)

export const addIdea = (page: Page, name: string) => addNamed(page, 'New stop in Ideas', name)

async function addNamed(page: Page, label: string, name: string) {
  const input = page.getByLabel(label)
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

export const ideas = (page: Page) => page.getByRole('region', { name: 'Ideas' })
export const stopsInIdeas = (page: Page) => ideas(page).getByRole('listitem')

/** Choose something from the menu of a day. */
export async function changeDay(page: Page, dayNumber: number, item: string) {
  await page.getByRole('button', { name: `Options for Day ${dayNumber}`, exact: true }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

export const deleteDay = (page: Page, dayNumber: number) => changeDay(page, dayNumber, 'Delete day')

/** What a stop or a day is moved by. */
export const handle = (page: Page, name: string) =>
  page.getByRole('button', { name: `Move ${name}`, exact: true })

/** Pick up a stop or a day, press these arrow keys and drop it. */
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

/** What the notice after a deletion says about who can still read it. */
export const KEPT_IN_HISTORY = 'Stays in the history for everyone.'

/** Delete a stop, and wait until it is gone and Undo has the focus. */
export async function deleteStop(page: Page, name: string) {
  await openStop(page, name)
  await editor(page).getByRole('button', { name: 'Delete stop' }).click()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeFocused()
}

// Text, because these tests are not compiled for a browser.
const HOLD_STORAGE = `new Promise((resolve) => {
  const opening = indexedDB.open('waypoint')
  opening.onsuccess = () => {
    const transaction = opening.result.transaction('pending', 'readwrite')
    transaction.oncomplete = () => opening.result.close()
    window.isHeld = true
    const keepBusy = () => {
      if (window.isHeld) transaction.objectStore('pending').count().onsuccess = keepBusy
    }
    keepBusy()
    resolve()
  }
})`

/** Make every change in this browser wait before it is saved. */
export const holdStorage = (page: Page) => page.evaluate(HOLD_STORAGE)
export const releaseStorage = (page: Page) => page.evaluate('window.isHeld = false')

const COUNT_SAVED_TRIPS = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const keys = opening.result.transaction('operations').objectStore('operations').getAllKeys()
    keys.onsuccess = () => {
      opening.result.close()
      resolve(new Set(keys.result.map(([, tripId]) => tripId)).size)
    }
  }
})`

/** How many trips this browser has a copy of. */
export const savedTripCount = (page: Page) => page.evaluate<number>(COUNT_SAVED_TRIPS)

/** Every operation of the trip once, and none missing. */
export async function expectGapless(
  server: RunningServer,
  tripId: string,
  madeHere: readonly string[],
) {
  const stored = await server.storedOperations(tripId)
  expect(new Set(stored).size).toBe(stored.length)
  const made = new Set(madeHere)
  expect(stored).toEqual(expect.arrayContaining([...made]))
  const seqs = [...made].map((id) => Number(id.split(' ')[1])).toSorted((a, b) => a - b)
  expect(seqs).toEqual(seqs.map((_, index) => index + 1))
}

/** Makes a tab neither hear nor tell the others anything, as in a version without shared tabs. */
const KEEP_TO_ITSELF = `
  delete Navigator.prototype.locks
  window.BroadcastChannel = class extends EventTarget {
    postMessage() {}
    close() {}
  }
`

/** Another tab of the same browser that only shares its storage, and is offline from now on. */
export async function openLoneTab(page: Page, tripId: string) {
  const lone = await page.context().newPage()
  await lone.addInitScript(KEEP_TO_ITSELF)
  let isDown = false
  await lone.routeWebSocket('**/api/sync', async (socket) => {
    if (isDown) await socket.close()
    else socket.connectToServer()
  })
  await lone.goto(`/trips/${tripId}`)
  await expect(connection(lone)).toHaveText('Online')
  isDown = true
  await lone.evaluate('window.dispatchEvent(new Event("offline"))')
  await expect(connection(lone)).toHaveText('Offline')
  return {
    lone,
    goOnline: async () => {
      isDown = false
      await lone.evaluate('window.dispatchEvent(new Event("online"))')
    },
  }
}

/** Set the clock of this page, also after it is loaded again. */
export async function setClock(page: Page, leadMs: number) {
  // Text, because these tests are not compiled for a browser.
  const script = `{
    window.rightNow ??= Date.now.bind(Date)
    Date.now = () => window.rightNow() + ${leadMs}
  }`
  await page.context().addInitScript(script)
  await page.evaluate(script)
}
