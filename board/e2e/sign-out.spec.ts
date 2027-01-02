import type { Browser, BrowserContextOptions, Page, Request, Route } from '@playwright/test'
import { readBrowser } from './saved-copy.ts'
import type { RunningServer } from './server.ts'
import { replicaOf, SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  changeRole,
  connection,
  createTrip,
  newEmail,
  openBrowser,
  openLoneTab,
  savedTripCount,
  signIn,
  stopsOn,
} from './trips.ts'

const signOutButton = (page: Page) => page.getByRole('button', { name: 'Sign out' })
const signInForm = (page: Page) => page.getByRole('button', { name: 'Send code' })
const dialog = (page: Page) => page.getByRole('alertdialog')

/** Ada has a trip with a stop, and looks at the list of trips. */
async function openList(
  browser: Browser,
  server: RunningServer,
  options: BrowserContextOptions = {},
) {
  const email = newEmail()
  const page = await openBrowser(browser, server, email, options)
  const context = page.context()
  const link = await SyncLink.of(context)
  const tripId = await createTrip(page, 'Lisbon')
  const { id: userId } = (await (await page.request.get('/api/me')).json()) as { id: string }
  await page.goto(`/trips/${tripId}`)
  await addStop(page, 1, 'Alfama')
  await expect.poll(link.acknowledged).toHaveLength(2)
  await expect(connection(page)).toHaveText('Online')
  await page.getByRole('link', { name: 'Your trips' }).click()
  await expect(page.getByRole('link', { name: 'Lisbon' })).toBeVisible()
  return { page, context, link, email, userId, tripId }
}

/** That nothing of a person is left, and nothing at all except the mark of the sign-out. */
async function expectNothingLeft(page: Page, ...traces: string[]) {
  const found = await readBrowser(page)
  const { 'waypoint signOut': marks, ...others } = found.stores
  expect(marks).toHaveLength(1)
  expect(Object.keys(others)).toHaveLength(9)
  expect(Object.values(others).flat()).toEqual([])
  expect([found.local, found.session, found.cookies]).toEqual([[], [], ''])
  for (const trace of traces) expect(JSON.stringify(found)).not.toContain(trace)
}

/** Nothing of the API gets through, as without a network. */
async function goOffline(page: Page, link: SyncLink) {
  await link.cut()
  await page.context().route('**/api/**', (route) => route.abort())
}

test('signing out deletes everything of the user in every tab and ends the session', async ({
  browser,
  server,
}) => {
  const { page, context, link, email, userId, tripId } = await openList(browser, server)
  const session = (await context.cookies())[0]?.value ?? ''
  const replica = replicaOf(link.sent()[0])
  const onTrip = await context.newPage()
  await onTrip.goto(`/trips/${tripId}`)
  await expect(connection(onTrip)).toHaveText('Online')
  // A code that was asked for in this browser names the user too.
  await page.evaluate(`localStorage.setItem('waypoint.asked-code', '{"email":"${email}"}')`)
  await page.evaluate('navigator.serviceWorker.ready.then(() => true)')

  await signOutButton(page).click()

  for (const tab of [page, onTrip]) {
    await expect(signInForm(tab)).toBeVisible()
    await expect(tab.getByLabel('Email')).toHaveValue('')
    await expectNothingLeft(tab, email, userId, tripId, 'Lisbon', 'Alfama')
  }
  const { cached } = await readBrowser(page)
  expect(cached.length).toBeGreaterThan(0)
  expect(cached.filter((url) => new URL(url).pathname.startsWith('/api'))).toEqual([])
  expect(await context.cookies()).toEqual([])
  const kept = { Cookie: `waypoint_session=${session}` }
  expect((await page.request.get('/api/me', { headers: kept })).status()).toBe(401)
  await expect.poll(link.openCount).toBe(0)

  // The next sign-in is a new replica, which gets the trip from the server.
  await signIn(context, server, await server.createUser(email))
  link.clear()
  await page.goto(`/trips/${tripId}`)
  await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
  await addStop(page, 1, 'Belém')
  await expect.poll(link.acknowledged).toHaveLength(2)
  expect(replicaOf(link.sent()[0])).not.toBe(replica)
})

test('someone signs out with the keyboard', async ({ browser, server }) => {
  const { page } = await openList(browser, server)

  await signOutButton(page).focus()
  await page.keyboard.press('Enter')

  await expect(signInForm(page)).toBeVisible()
})

test('someone signs out by touch on a phone', async ({ browser, server }) => {
  const phone = { hasTouch: true, isMobile: true, viewport: { width: 375, height: 667 } }
  const { page } = await openList(browser, server, phone)
  expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(375)

  await signOutButton(page).tap()

  await expect(signInForm(page)).toBeVisible()
})

test('a sign-in in another browser goes on', async ({ browser, server }) => {
  const { page, email, tripId } = await openList(browser, server)
  const phone = await openBrowser(browser, server, email)
  await phone.goto(`/trips/${tripId}`)
  await expect(connection(phone)).toHaveText('Online')

  await signOutButton(page).click()
  await expect(signInForm(page)).toBeVisible()

  await addStop(phone, 1, 'Belém')
  await expect(connection(phone)).toHaveText('Online')
  await expect(stopsOn(phone, 1)).toHaveText(['Alfama', 'Belém'])
  expect((await phone.request.get('/api/me')).ok()).toBe(true)
})

test('changes that would be lost are counted by trip, and the user can cancel', async ({
  browser,
  server,
}) => {
  const { page, context, link, email } = await openList(browser, server)
  const owner = await openBrowser(browser, server, newEmail())
  const porto = await createTrip(owner, 'Porto')
  await server.addMember(porto, email, 'editor')
  await page.goto(`/trips/${porto}`)
  await expect(connection(page)).toHaveText('Online')
  // One trip with changes that are not accepted, and then one with pending changes.
  await link.cut()
  await addStop(page, 1, 'Ribeira')
  await expect(stopsOn(page, 1)).toHaveText(['Ribeira'])
  await changeRole(owner, porto, email, 'viewer')
  link.restore()
  await expect(page.getByText('not accepted').first()).toBeVisible()
  await link.cut()
  await page.getByRole('link', { name: 'Your trips' }).click()

  await signOutButton(page).click()
  await expect(dialog(page)).toContainText('You made changes to 1 trip that were not sent')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  await expect(signOutButton(page)).toBeFocused()

  await page.getByRole('link', { name: 'Lisbon' }).click()
  await addStop(page, 1, 'Belém')
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém'])
  await page.getByRole('link', { name: 'Your trips' }).click()
  await signOutButton(page).click()
  await expect(dialog(page)).toContainText('You made changes to 2 trips')
  await expect(dialog(page)).toContainText('will be lost')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog(page)).toBeHidden()
  expect(await context.cookies()).toHaveLength(1)
  expect(await savedTripCount(page)).toBe(2)

  await signOutButton(page).click()
  await dialog(page).getByRole('button', { name: 'Sign out' }).click()

  await expect(signInForm(page)).toBeVisible()
  await expectNothingLeft(page, email, 'Ribeira', 'Belém')
})

test('someone who agreed to lose changes to one trip is asked again if it is two by then', async ({
  browser,
  server,
}) => {
  const { page, context, link, tripId } = await openList(browser, server)
  const tab = await context.newPage()
  const porto = await createTrip(tab, 'Porto')
  await tab.goto(`/trips/${porto}`)
  await expect(connection(tab)).toHaveText('Online')
  const lisbon = await context.newPage()
  await lisbon.goto(`/trips/${tripId}`)
  await expect(connection(lisbon)).toHaveText('Online')
  await link.cut()
  await addStop(lisbon, 1, 'Belém')
  await expect(stopsOn(lisbon, 1)).toHaveText(['Alfama', 'Belém'])
  await signOutButton(page).click()
  await expect(dialog(page)).toContainText('You made changes to 1 trip ')
  await addStop(tab, 1, 'Ribeira')
  await expect(stopsOn(tab, 1)).toHaveText(['Ribeira'])

  await dialog(page).getByRole('button', { name: 'Sign out' }).click()

  await expect(dialog(page)).toContainText('You made changes to 2 trips ')
  expect(await context.cookies()).toHaveLength(1)
  expect(await savedTripCount(page)).toBe(2)
  await dialog(page).getByRole('button', { name: 'Sign out' }).click()
  await expect(signInForm(page)).toBeVisible()
  await expectNothingLeft(page, 'Belém', 'Ribeira')
})

test('someone can sign out although the browser has no room to note it', async ({
  browser,
  server,
}) => {
  const { page, link, email, tripId } = await openList(browser, server)
  await page.addInitScript(`
    const { put } = IDBObjectStore.prototype
    IDBObjectStore.prototype.put = function (value, key) {
      if (value.isSigningOut) throw new DOMException('No room', 'QuotaExceededError')
      return put.call(this, value, key)
    }
  `)
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  await link.cut()
  await addStop(page, 1, 'Belém')
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém'])
  await page.getByRole('link', { name: 'Your trips' }).click()

  await signOutButton(page).click()
  await expect(dialog(page)).toContainText('You made changes to 1 trip ')
  await dialog(page).getByRole('button', { name: 'Sign out' }).click()

  await expect(signInForm(page)).toBeVisible()
  await expectNothingLeft(page, email, 'Belém')
})

test('without a connection nothing is deleted, and the board says so', async ({
  browser,
  server,
}) => {
  const { page, context, link, email } = await openList(browser, server)
  await goOffline(page, link)

  await signOutButton(page).click()

  await expect(dialog(page)).toContainText('You are not signed out yet')
  await expect(dialog(page)).toContainText('Waypoint cannot be reached.')
  await expect(dialog(page)).toContainText('Nothing was deleted from this browser.')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  // Nor later, when there is a connection again.
  await page.goto('/')
  await expect(page.getByText(`Signed in as ${email}`)).toBeVisible()
  await page.getByRole('link', { name: 'Lisbon' }).click()
  await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
  await context.unroute('**/api/**')
  link.restore()
  await page.reload()
  await expect(connection(page)).toHaveText('Online')
})

test('signing out can be repeated if the answer got lost', async ({ browser, server }) => {
  const { page, context, email } = await openList(browser, server)
  await context.route('**/api/sign-in', async (route) => {
    await route.fetch()
    await route.abort()
  })
  await signOutButton(page).click()
  await expect(dialog(page)).toContainText('You are not signed out yet')
  expect((await page.request.get('/api/me')).status()).toBe(401)
  await context.unroute('**/api/sign-in')

  await dialog(page).getByRole('button', { name: 'Sign out' }).click()

  await expect(signInForm(page)).toBeVisible()
  await expectNothingLeft(page, email)
})

test('the page that signs out says that the answer got lost, also if it saw that the session is over', async ({
  browser,
  server,
}) => {
  const { page, context, email } = await openList(browser, server)
  const loseAnswer = async (route: Route) => {
    await route.fetch()
    // It must not begin another sign-out when it sees that the session is over.
    const isSignOut = (request: Request) => request.method() === 'DELETE'
    const another = page.waitForRequest(isSignOut, { timeout: 1_000 }).catch(() => null)
    const list = page.waitForResponse('**/api/trips')
    await page.evaluate("void window.dispatchEvent(new Event('online'))")
    expect((await list).status()).toBe(401)
    await another
    await route.abort()
  }
  await context.route('**/api/sign-in', loseAnswer, { times: 1 })

  await signOutButton(page).click()

  await expect(dialog(page)).toContainText('You are not signed out yet')
  await dialog(page).getByRole('button', { name: 'Sign out' }).click()
  await expect(signInForm(page)).toBeVisible()
  await expectNothingLeft(page, email)
})

test('an expired session can be signed out of', async ({ browser, server }) => {
  const { page, context, email } = await openList(browser, server)
  await context.clearCookies()
  await page.reload()
  await expect(page.getByText('Your sign-in has expired')).toBeVisible()

  await signOutButton(page).click()

  await expect(signInForm(page)).toBeVisible()
  await expectNothingLeft(page, email)
})

/**
 * Close the page while it signs out. The request is held in the page, because Playwright lets one
 * that it holds itself through to the server once the page is closed.
 */
async function closeWhileSigningOut(page: Page, { isEnded }: { isEnded: boolean }) {
  await page.evaluate(`{
    const original = window.fetch
    window.fetch = async (url, options) => {
      if (options?.method !== 'DELETE') return original(url, options)
      if (${isEnded}) await original(url, options)
      window.isHeld = true
      return new Promise(() => {})
    }
  }`)
  await signOutButton(page).click()
  await page.waitForFunction('window.isHeld')
  await page.close()
}

for (const isEnded of [true, false]) {
  test(`signing out is finished after the page was closed ${isEnded ? 'after' : 'before'} the server heard of it`, async ({
    browser,
    server,
  }) => {
    const { page, context, email } = await openList(browser, server)
    const [session] = await context.cookies()
    await closeWhileSigningOut(page, { isEnded })
    expect(await context.cookies()).toHaveLength(isEnded ? 0 : 1)

    const reopened = await context.newPage()
    await reopened.goto('/')

    await expect(signInForm(reopened)).toBeVisible()
    await expectNothingLeft(reopened, email)
    const headers = { Cookie: `waypoint_session=${session?.value}` }
    expect((await reopened.request.get('/api/me', { headers })).status()).toBe(401)
  })
}

/** Returns another tab, opened before the sign-out of which the server never heard. */
async function beginAndClose(page: Page, tripId: string) {
  const onTrip = await page.context().newPage()
  await onTrip.goto(`/trips/${tripId}`)
  await expect(connection(onTrip)).toHaveText('Online')
  await closeWhileSigningOut(page, { isEnded: false })
  return onTrip
}

test('a sign-out that cannot be finished yet shows no trips until it is', async ({
  browser,
  server,
}) => {
  const { page, context, link, email, tripId } = await openList(browser, server)
  const tab = await beginAndClose(page, tripId)
  await goOffline(tab, link)
  for (const attempt of ['first', 'second']) {
    await tab.goto(attempt === 'first' ? '/' : `/trips/${tripId}`)
    await expect(tab.getByText('You are not signed out yet.')).toBeVisible()
    await expect(tab.getByText('Nothing was deleted from this browser.')).toBeVisible()
    await expect(tab.getByText('Lisbon')).toHaveCount(0)
  }
  expect(await savedTripCount(tab)).toBe(1)

  await context.unroute('**/api/**')
  await tab.getByRole('button', { name: 'Try again' }).click()
  await expect(signInForm(tab)).toBeVisible()
  await expectNothingLeft(tab, email)
})

test('a change made after a sign-out was begun is not deleted without asking', async ({
  browser,
  server,
}) => {
  const { page, link, tripId } = await openList(browser, server)
  const tab = await beginAndClose(page, tripId)
  await link.cut()
  await addStop(tab, 1, 'Belém')
  await expect(stopsOn(tab, 1)).toHaveText(['Alfama', 'Belém'])

  await tab.goto('/')

  await expect(tab.getByRole('link', { name: 'Lisbon' })).toBeVisible()
  await signOutButton(tab).click()
  await expect(dialog(tab)).toContainText('You made changes to 1 trip')
})

test('a change made while the server is asked is not deleted without asking', async ({
  browser,
  server,
}) => {
  const { page, context, link, tripId } = await openList(browser, server)
  const tab = await context.newPage()
  await tab.goto(`/trips/${tripId}`)
  await expect(connection(tab)).toHaveText('Online')
  await link.cut()
  await page.route('**/api/sign-in', async (route) => {
    await addStop(tab, 1, 'Belém')
    await expect(stopsOn(tab, 1)).toHaveText(['Alfama', 'Belém'])
    await route.continue()
  })

  await signOutButton(page).click()

  await expect(dialog(page)).toContainText('You made changes to 1 trip')
  await expect(stopsOn(tab, 1)).toHaveText(['Alfama', 'Belém'])
  await page.unroute('**/api/sign-in')
  await dialog(page).getByRole('button', { name: 'Sign out' }).click()
  for (const each of [page, tab]) await expect(signInForm(each)).toBeVisible()
  await expectNothingLeft(page, 'Belém')
})

test('a trip that is open in another tab finishes what a closed tab began', async ({
  browser,
  server,
}) => {
  const { page, context, email, tripId } = await openList(browser, server)
  const onTrip = await context.newPage()
  await onTrip.goto(`/trips/${tripId}`)
  await expect(connection(onTrip)).toHaveText('Online')
  await page.route('**/api/sign-in', async (route) => {
    await route.fetch()
  })
  await signOutButton(page).click()

  await expect(signInForm(onTrip)).toBeVisible()
  await expectNothingLeft(onTrip, email)
})

test('what another user has pending in the same browser stays', async ({ browser, server }) => {
  const { page, context, link, email, userId, tripId } = await openList(browser, server)
  const graceEmail = newEmail()
  await page.getByRole('link', { name: 'Lisbon' }).click()
  await link.cut()
  await addStop(page, 1, 'Pending')
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Pending'])
  await signIn(context, server, await server.createUser(graceEmail))
  await page.goto('/')
  await expect(page.getByText(`Signed in as ${graceEmail}`)).toBeVisible()
  await expect(page.getByText('You have no trips yet')).toBeVisible()

  await signOutButton(page).click()

  // Without a question, because nothing of the one who signs out gets lost.
  await expect(signInForm(page)).toBeVisible()
  const { stores } = await readBrowser(page)
  expect(JSON.stringify(stores)).not.toContain(graceEmail)
  expect(stores['waypoint pending']?.map(([key]) => (key as string[])[0])).toEqual([userId, userId])
  link.restore()
  await signIn(context, server, await server.createUser(email))
  await page.goto('/')
  await expect.poll(async () => (await server.storedOperations(tripId)).length).toBe(10)
  await page.getByRole('link', { name: 'Lisbon' }).click()
  await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Pending'])
})

test('a tab that did not hear of it saves nothing any more, also once someone else is there', async ({
  browser,
  server,
}) => {
  const { page, context, email, userId, tripId } = await openList(browser, server)
  const { lone } = await openLoneTab(page, tripId)
  await signOutButton(page).click()
  await expect(signInForm(page)).toBeVisible()
  const graceEmail = newEmail()
  await signIn(context, server, await server.createUser(graceEmail))
  await page.reload()
  await expect(page.getByText('You have no trips yet')).toBeVisible()

  await addStop(lone, 1, 'Too late')

  // It finds out now, and shows what the others do.
  await expect(lone.getByText(`Signed in as ${graceEmail}`)).toBeVisible()
  const left = JSON.stringify(await readBrowser(page))
  for (const trace of [email, userId, tripId, 'Too late']) expect(left).not.toContain(trace)
})

test('a page that the browser kept leaves when it is shown again', async ({ browser, server }) => {
  const { page, tripId } = await openList(browser, server)
  const { lone } = await openLoneTab(page, tripId)
  await signOutButton(page).click()
  await expect(signInForm(page)).toBeVisible()
  await expect(stopsOn(lone, 1)).toHaveText(['Alfama'])

  await lone.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow'))")

  await expect(signInForm(lone)).toBeVisible()
})
