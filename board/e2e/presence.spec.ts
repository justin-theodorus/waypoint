import { type Browser, devices, type Locator, type Page } from '@playwright/test'
import { BaseMap } from './base-map.ts'
import { centre, fingerOn, mouseOf, pickUp } from './pointers.ts'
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
  handle,
  ideas,
  memberUrl,
  nameIn,
  newEmail,
  openBrowser,
  openStop,
  stopsInIdeas,
  stopsOn,
  voteButton,
} from './trips.ts'

const LAPTOP = { viewport: { width: 1440, height: 900 } }
const SMALL_LAPTOP = { viewport: { width: 1024, height: 640 } }
const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15']
const PHONE = { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch }

const people = (page: Page) =>
  page.getByRole('list', { name: 'On this trip now' }).getByRole('listitem')
const person = (page: Page, name: string) => people(page).filter({ hasText: name })
const pointers = (page: Page) => page.getByTestId('pointer')
const tab = (page: Page, name: string) => page.getByRole('tab', { name })

/** A trip with two stops on day 2, open in the browser of its owner. */
async function openAsOwner(browser: Browser, server: RunningServer, options: object = LAPTOP) {
  const email = newEmail()
  const ada = await openBrowser(browser, server, email, options)
  const tripId = await createTrip(ada)
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 2, 'Alfama')
  await addStop(ada, 2, 'Belém')
  await expect(stopsOn(ada, 2)).toHaveCount(2)
  await expect(connection(ada)).toHaveText('Online')
  return { ada, adaName: nameIn(email), tripId }
}

async function openAsMember(
  browser: Browser,
  server: RunningServer,
  tripId: string,
  {
    role = 'editor',
    options = SMALL_LAPTOP,
  }: { role?: 'editor' | 'viewer'; options?: object } = {},
) {
  const email = newEmail()
  const page = await openBrowser(browser, server, email, options)
  await server.addMember(tripId, email, role)
  await page.goto(`/trips/${tripId}`)
  await expect(connection(page)).toHaveText('Online')
  await expect(stopsOn(page, 2)).toHaveCount(2)
  return { page, email, name: nameIn(email) }
}

/** Move the mouse to a point given in parts of an element. */
async function pointAt(page: Page, target: Locator, x: number, y: number) {
  const box = await target.boundingBox()
  if (!box) throw new Error('the element is not visible')
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y)
}

/** Where the only pointer on the page is, in parts of an element. */
async function pointerWithin(page: Page, target: Locator) {
  const [pointer, box] = [await pointers(page).boundingBox(), await target.boundingBox()]
  if (!pointer || !box) throw new Error('the pointer or the element is not visible')
  return { x: (pointer.x - box.x) / box.width, y: (pointer.y - box.y) / box.height }
}

test('pointers are at the same spot of a day or stop on another screen', async ({
  browser,
  server,
}) => {
  const { ada, adaName, tripId } = await openAsOwner(browser, server)
  const { page: grace, name: graceName } = await openAsMember(browser, server, tripId)
  await expect(people(ada)).toHaveText(['You', graceName])
  await expect(people(grace)).toHaveText(['You', adaName])
  await expect(pointers(ada)).toHaveCount(0)
  // The same day is elsewhere on her screen, and scrolled.
  await grace.getByRole('button', { name: 'Add a day' }).scrollIntoViewIfNeeded()

  const alfama = (page: Page) => stopsOn(page, 2).first()
  for (const { target, name, x, y } of [
    { target: alfama, name: 'Alfama', x: 0.75, y: 0.5 },
    { target: alfama, name: 'Alfama', x: 0.25, y: 0.25 },
    { target: (page: Page) => day(page, 2), name: 'Day 2', x: 0.5, y: 0.04 },
    { target: (page: Page) => day(page, 3), name: 'Day 3', x: 0.9, y: 0.9 },
  ]) {
    await pointAt(ada, target(ada), x, y)
    await expect(people(grace)).toHaveText(['You', `${adaName}on ${name}`])
    await expect(async () => {
      const at = await pointerWithin(grace, target(grace))
      expect(at.x).toBeCloseTo(x, 1)
      expect(at.y).toBeCloseTo(y, 1)
    }).toPass()
  }

  // Off the days there is nothing that it could be drawn on.
  await pointAt(ada, ideas(ada), 0.5, 0.5)
  await expect(pointers(grace)).toHaveCount(0)
  await expect(people(grace)).toHaveText(['You', adaName])
})

test('others see what someone is moving, by mouse or keyboard', async ({ browser, server }) => {
  const { ada, adaName, tripId } = await openAsOwner(browser, server)
  const { page: grace } = await openAsMember(browser, server, tripId)
  const moved = grace.getByTestId('moved-by-other')

  await pickUp(ada, mouseOf(ada), 'Alfama')
  await expect(people(grace)).toHaveText(['You', `${adaName}moving Alfama`])
  await expect(stopsOn(grace, 2).first().getByTestId('moved-by-other')).toHaveCount(1)
  // The pointer is over the day below what is dragged.
  await ada.mouse.move(...asPair(await centre(day(ada, 3))), { steps: 5 })
  await expect(day(grace, 3).getByTestId('pointer')).toBeVisible()
  await expect(people(grace)).toHaveText(['You', `${adaName}moving Alfama`])
  await ada.mouse.up()
  await expect(moved).toHaveCount(0)
  await expect(stopsOn(grace, 3)).toHaveText(['Alfama'])

  await handle(ada, 'Day 1').focus()
  await ada.keyboard.press('Space')
  await expect(people(grace)).toHaveText(['You', `${adaName}moving Day 1`])
  await expect(day(grace, 1).getByTestId('moved-by-other')).toHaveCount(1)
  await ada.keyboard.press('Escape')
  await expect(moved).toHaveCount(0)
})

const asPair = ({ x, y }: { x: number; y: number }): [number, number] => [x, y]

test('someone on a phone is on a day or a stop, without a pointer', async ({ browser, server }) => {
  const { ada, tripId } = await openAsOwner(browser, server)
  const { page: phone, name: phoneName } = await openAsMember(browser, server, tripId, {
    options: PHONE,
  })

  await day(phone, 3).scrollIntoViewIfNeeded()
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Day 3`])

  await day(phone, 2).scrollIntoViewIfNeeded()
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Day 2`])
  await phone.getByRole('button', { name: 'Belém', exact: true }).tap()
  await expect(phone.getByRole('dialog')).toBeVisible()
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Belém`])
  await expect(pointers(ada)).toHaveCount(0)

  // The phone shows the pointers of others.
  await phone.getByRole('dialog').getByRole('button', { name: 'Close' }).tap()
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Day 2`])
  await pointAt(ada, day(ada, 2), 0.5, 0.04)
  await expect(day(phone, 2).getByTestId('pointer')).toBeInViewport()
})

test('a viewer is in the list but has no pointer', async ({ browser, server }) => {
  const { ada, tripId } = await openAsOwner(browser, server)
  const {
    page: vera,
    name: veraName,
    email,
  } = await openAsMember(browser, server, tripId, { role: 'viewer' })

  await pointAt(vera, stopsOn(vera, 2).first(), 0.5, 0.5)
  await expect(people(ada)).toHaveText(['You', `${veraName}on Alfama`])
  await expect(pointers(ada)).toHaveCount(0)
  await pointAt(ada, stopsOn(ada, 2).first(), 0.5, 0.5)
  await expect(pointers(vera)).toHaveCount(1)

  await changeRole(ada, tripId, email, 'editor')
  await expect(vera.getByLabel('New stop on day 1')).toBeVisible()
  // Low enough to stay on the day when the notice for viewers moves it down.
  await pointAt(vera, day(vera, 1), 0.5, 0.6)
  await expect(day(ada, 1).getByTestId('pointer')).toHaveCount(1)
  await changeRole(ada, tripId, email, 'viewer')
  await expect(pointers(ada)).toHaveCount(0)
  await expect(people(ada)).toHaveText(['You', `${veraName}on Day 1`])
})

test('people disappear when they leave, lose their connection or are removed', async ({
  browser,
  server,
}) => {
  const { ada, tripId } = await openAsOwner(browser, server)
  const { page: grace } = await openAsMember(browser, server, tripId)
  const { page: mary, email } = await openAsMember(browser, server, tripId)
  await expect(people(ada)).toHaveCount(3)
  await expect(people(mary)).toHaveCount(3)

  await grace.getByRole('link', { name: 'Your trips' }).click()
  await expect(people(ada)).toHaveCount(2)
  await grace.goBack()
  await expect(people(ada)).toHaveCount(3)
  await expect(people(grace)).toHaveCount(3)

  // Nothing gets through any more, and nothing says that it ended.
  await grace.context().setOffline(true)
  await expect(people(grace)).toHaveCount(0)
  await expect(people(ada)).toHaveCount(2)
  await grace.context().setOffline(false)
  await expect(people(ada)).toHaveCount(3)
  await expect(people(grace)).toHaveCount(3)

  await ada.request.delete(await memberUrl(ada, tripId, email))
  await expect(people(ada)).toHaveCount(2)
  await expect(mary.getByText('you are not a member')).toBeVisible()
  await expect(people(mary)).toHaveCount(0)
})

test('someone with several tabs and devices is one person', async ({ browser, server }) => {
  const { ada, adaName, tripId } = await openAsOwner(browser, server)
  const {
    page: first,
    name: graceName,
    email,
  } = await openAsMember(browser, server, tripId, { options: LAPTOP })
  const link = await SyncLink.of(first.context())
  await first.reload()
  await expect(people(first)).toHaveCount(2)
  const second = await first.context().newPage()
  await second.goto(`/trips/${tripId}`)
  await expect(people(second)).toHaveText(['You', adaName])
  const phone = await openBrowser(browser, server, email, PHONE)
  await phone.goto(`/trips/${tripId}`)
  await expect(people(phone)).toHaveText(['You', adaName])

  // Both tabs share a connection, whichever is used.
  await pointAt(second, day(second, 3), 0.5, 0.04)
  await expect(people(ada)).toHaveText(['You', `${graceName}on Day 3`])
  await pointAt(first, day(first, 2), 0.5, 0.04)
  await expect(people(ada)).toHaveText(['You', `${graceName}on Day 2`])
  await expect(pointers(ada)).toHaveCount(1)
  expect(link.openCount()).toBe(1)
  for (const page of [first, second, phone]) {
    await pointAt(ada, day(ada, 1), 0.5, 0.1)
    await expect(people(page)).toHaveText(['You', `${adaName}on Day 1`])
    await expect(day(page, 1).getByTestId('pointer')).toHaveCount(1)
  }

  await first.close()
  await expect(connection(second)).toHaveText('Online')
  await expect(people(second)).toHaveText(['You', `${adaName}on Day 1`])
  await pointAt(second, day(second, 3), 0.5, 0.04)
  await expect(people(ada)).toHaveText(['You', `${graceName}on Day 3`])
  await second.close()
  await expect(people(ada)).toHaveText(['You', graceName])
  await phone.close()
  await expect(people(ada)).toHaveText(['You'])
})

test('a stop in the editor is where its reader is, and other trips are not', async ({
  browser,
  server,
}) => {
  const { ada, tripId } = await openAsOwner(browser, server)
  const { page: grace, name: graceName } = await openAsMember(browser, server, tripId)

  await openStop(grace, 'Belém')
  await expect(people(ada)).toHaveText(['You', `${graceName}on Belém`])
  await grace.keyboard.press('Escape')

  // The list of trips brings the copy of each one up to date, which is no visit.
  await grace.goto('/')
  await expect(grace.getByRole('link', { name: 'Lisbon with friends' })).toBeVisible()
  await expect(people(ada)).toHaveText(['You'])
  await grace.waitForTimeout(1_000)
  await expect(people(ada)).toHaveText(['You'])
})

test('people show on the cards in Ideas, also to viewers', async ({ browser, server }) => {
  const { ada, adaName, tripId } = await openAsOwner(browser, server)
  await addIdea(ada, 'Sintra')
  const { page: grace, name: graceName } = await openAsMember(browser, server, tripId)
  const { page: vera, name: veraName } = await openAsMember(browser, server, tripId, {
    role: 'viewer',
  })
  const sintra = (page: Page) => stopsInIdeas(page).first()

  await pointAt(ada, sintra(ada), 0.25, 0.5)
  for (const page of [grace, vera]) {
    await expect(person(page, adaName)).toHaveText(`${adaName}on Sintra`)
    await expect(async () => {
      const at = await pointerWithin(page, sintra(page))
      expect(at.x).toBeCloseTo(0.25, 1)
      expect(at.y).toBeCloseTo(0.5, 1)
    }).toPass()
  }

  // The mark of the pointer is not in the way of voting.
  await ada.mouse.move(0, 0)
  await pointAt(grace, voteButton(grace, 'yes', 'Sintra'), 0.5, 0.5)
  await expect(person(ada, graceName)).toHaveText(`${graceName}on Sintra`)
  await expect(sintra(ada).getByTestId('pointer')).toHaveCount(1)
  await voteButton(ada, 'yes', 'Sintra').click()
  await expect(voteButton(ada, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  await grace.mouse.move(0, 0)

  await pointAt(vera, sintra(vera), 0.5, 0.5)
  await expect(person(ada, veraName)).toHaveText(`${veraName}on Sintra`)

  await pickUp(ada, mouseOf(ada), 'Sintra')
  for (const page of [grace, vera]) {
    await expect(person(page, adaName)).toHaveText(`${adaName}moving Sintra`)
    await expect(sintra(page).getByTestId('moved-by-other')).toHaveCount(1)
  }
  await ada.keyboard.press('Escape')
})

test('someone who looks at another part of the trip is on no day or stop', async ({
  browser,
  server,
}) => {
  const { ada, adaName, tripId } = await openAsOwner(browser, server)
  const { page: phone, name: phoneName } = await openAsMember(browser, server, tripId, {
    options: PHONE,
  })
  await day(phone, 2).scrollIntoViewIfNeeded()
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Day 2`])
  await pointAt(ada, day(ada, 3), 0.5, 0.04)
  await expect(people(phone)).toHaveText(['You', `${adaName}on Day 3`])

  const finger = await fingerOn(phone)
  const openTab = async (name: string) => {
    await finger.down(await centre(tab(phone, name)))
    // As long as a real one, in which the board already looks where they are.
    await phone.waitForTimeout(200)
    await finger.up()
  }
  await openTab('Expenses')
  await expect(people(ada)).toHaveText(['You', phoneName])
  // The list stays, whichever part is shown.
  await expect(people(phone)).toHaveText(['You', `${adaName}on Day 3`])
  await BaseMap.of(ada.context())
  await tab(ada, 'Map').click()
  await pointAt(ada, ada.getByRole('tabpanel', { name: 'Map' }), 0.5, 0.5)
  await expect(people(phone)).toHaveText(['You', adaName])

  await openTab('Plan')
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Day 2`])
  await openTab('History')
  await expect(people(ada)).toHaveText(['You', phoneName])
  await openTab('Plan')
  await expect(people(ada)).toHaveText(['You', `${phoneName}on Day 2`])
  await tab(ada, 'Plan').click()
  await pointAt(ada, day(ada, 3), 0.5, 0.04)
  await expect(people(phone)).toHaveText(['You', `${adaName}on Day 3`])
  await expect(pointers(phone)).toHaveCount(1)
})
