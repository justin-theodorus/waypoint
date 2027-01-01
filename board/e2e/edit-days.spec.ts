import type { Page } from '@playwright/test'
import { announcement, centre, drag, fingerOn, mouseOf, pickUp } from './pointers.ts'
import { expect, test } from './test.ts'
import {
  addStop,
  changeDay,
  connection,
  createTrip,
  day,
  deleteDay,
  deleteStop,
  editor,
  handle,
  ideas,
  KEPT_IN_HISTORY,
  newEmail,
  openBrowser,
  openSharedTrip,
  openStop,
  save,
  stopsInIdeas,
  stopsOn,
} from './trips.ts'

const days = (page: Page) => page.getByRole('region', { name: /^Day / })
const addDay = (page: Page) => page.getByRole('button', { name: 'Add a day' })
const undo = (page: Page) => page.getByRole('button', { name: 'Undo' })
const tripTitle = (page: Page) => page.getByRole('heading', { level: 2 })

async function openTripEditor(page: Page) {
  await page.getByRole('button', { name: 'Edit trip' }).click()
  await expect(editor(page)).toBeVisible()
}

/** One stop on each day, named after the day it starts on. */
async function openTripWithStops(...args: Parameters<typeof openSharedTrip>) {
  const pages = await openSharedTrip(...args)
  for (const number of [1, 2, 3]) await addStop(pages[0], number, `Stop ${number}`)
  await expect(stopsOn(pages[1], 3)).toHaveText(['Stop 3'])
  return pages
}

/** Expect the stops from openTripWithStops on the days in this order, with the same dates. */
async function expectDays(page: Page, ...stops: string[]) {
  await expect(days(page)).toHaveCount(stops.length)
  for (const [index, stop] of stops.entries()) {
    await expect(stopsOn(page, index + 1)).toHaveText([stop])
    await expect(day(page, index + 1)).toContainText(`May ${index + 1}`)
  }
}

test('changing the start date moves every day for everyone', async ({ browser, server }) => {
  const [ada, grace] = await openTripWithStops(browser, server)

  await openTripEditor(ada)
  await ada.getByLabel('Start date').fill('2027-12-31')
  await save(ada)

  await expect(editor(ada)).toHaveCount(0)
  await expect(ada.getByRole('button', { name: 'Edit trip' })).toBeFocused()
  for (const page of [ada, grace]) {
    await expect(day(page, 1)).toContainText('Fri, Dec 31')
    await expect(day(page, 2)).toContainText('Sat, Jan 1')
    await expect(day(page, 3)).toContainText('Sun, Jan 2')
    await expect(page.getByText('Lisbon, Dec 31, 2027 – Jan 2, 2028')).toBeVisible()
    await expect(stopsOn(page, 2)).toHaveText(['Stop 2'])
  }
})

test('the trip is renamed while someone else changes its destination', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await openTripEditor(ada)
  await ada.getByLabel('Name').fill('  Portugal ')
  await openTripEditor(grace)
  await grace.getByLabel('Destination').fill('Lisbon and Porto')
  await save(grace)
  await expect(ada.getByLabel('Destination')).toHaveValue('Lisbon and Porto')
  await save(ada)

  for (const page of [ada, grace]) {
    await expect(tripTitle(page)).toHaveText('Portugal')
    await expect(page.getByText('Lisbon and Porto, May 1 – 3, 2027')).toBeVisible()
  }
  await expect(connection(ada)).toHaveText('Online')
  await ada.getByRole('link', { name: 'Your trips' }).click()
  await expect(ada.getByRole('listitem')).toContainText(['Portugal'])
})

test('a trip always has a name, a destination and a start date', async ({ browser, server }) => {
  const [ada] = await openSharedTrip(browser, server)
  await openTripEditor(ada)
  for (const [label, wrong, right] of [
    ['Name', '  ', 'Portugal'],
    ['Destination', '', 'Porto'],
    ['Start date', '', '2027-06-01'],
    // Its last days would have no date.
    ['Start date', '9999-12-31', '2027-06-01'],
  ] as const) {
    await ada.getByLabel(label).fill(wrong)
    await save(ada)
    await expect(ada.getByLabel(label)).toBeFocused()
    await expect(editor(ada)).toBeVisible()
    await ada.getByLabel(label).fill(right)
  }
  await ada.keyboard.press('Enter')
  await expect(tripTitle(ada)).toHaveText('Portugal')
})

test('a day is dragged with its stops by its handle', async ({ browser, server }) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  const mouse = mouseOf(ada)

  const last = await centre(day(ada, 3))
  await pickUp(ada, mouse, 'Day 1')
  await mouse.move({ x: last.x + 20, y: last.y })
  await expect(ada.getByTestId('landing')).toBeVisible()
  await expectDays(ada, 'Stop 1', 'Stop 2', 'Stop 3')
  await mouse.up()
  for (const page of [ada, grace]) await expectDays(page, 'Stop 2', 'Stop 3', 'Stop 1')
  await expect(announcement(ada)).toHaveText('Dropped Day 1 at position 3 of 3.')

  await drag(ada, mouse, 'Day 3', await centre(ideas(ada)))
  for (const page of [ada, grace]) await expectDays(page, 'Stop 1', 'Stop 2', 'Stop 3')

  await pickUp(ada, mouse, 'Day 2')
  await mouse.move(await centre(ideas(ada)))
  await ada.keyboard.press('Escape')
  await mouse.up()
  await expect(announcement(ada)).toHaveText('Day 2 is back at position 2 of 3.')
  await expectDays(ada, 'Stop 1', 'Stop 2', 'Stop 3')
})

test('a day is dragged by touch', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail(), {
    hasTouch: true,
    isMobile: true,
    viewport: { width: 1000, height: 900 },
  })
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await addStop(ada, 2, 'Sintra')

  await drag(ada, await fingerOn(ada), 'Day 2', await centre(ideas(ada)))

  await expect(stopsOn(ada, 1)).toHaveText(['Sintra'])
})

test('a day is moved from the keyboard, with announcements', async ({ browser, server }) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  await expect(handle(ada, 'Day 2')).toHaveAccessibleDescription(/Press Space to pick up the day/)

  await handle(ada, 'Day 1').focus()
  await ada.keyboard.press('Space')
  await expect(announcement(ada)).toHaveText('Picked up Day 1. Position 1 of 3.')
  await ada.keyboard.press('ArrowLeft')
  await ada.keyboard.press('ArrowRight')
  await expect(announcement(ada)).toHaveText('Position 2 of 3.')
  await ada.keyboard.press('ArrowRight')
  await ada.keyboard.press('Space')
  await expect(announcement(ada)).toHaveText('Dropped Day 1 at position 3 of 3.')
  for (const page of [ada, grace]) await expectDays(page, 'Stop 2', 'Stop 3', 'Stop 1')
  await expect(handle(ada, 'Day 3')).toBeFocused()

  await ada.keyboard.press('Enter')
  await ada.keyboard.press('ArrowLeft')
  await ada.keyboard.press('Escape')
  await expect(announcement(ada)).toHaveText('Day 3 is back at position 3 of 3.')
  await expectDays(ada, 'Stop 2', 'Stop 3', 'Stop 1')
})

test('a day keeps its new neighbours when someone else adds a day meanwhile', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  await handle(ada, 'Day 3').focus()
  await ada.keyboard.press('Space')
  await ada.keyboard.press('ArrowLeft')

  await changeDay(grace, 1, 'Add a day before')
  await expect(days(ada)).toHaveCount(4)
  await ada.keyboard.press('Space')

  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveCount(0)
    await expect(stopsOn(page, 2)).toHaveText(['Stop 1'])
    await expect(stopsOn(page, 3)).toHaveText(['Stop 3'])
    await expect(stopsOn(page, 4)).toHaveText(['Stop 2'])
  }
})

test('a move of a day ends when someone deletes that day', async ({ browser, server }) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  const mouse = mouseOf(ada)
  await pickUp(ada, mouse, 'Day 1')
  await mouse.move(await centre(day(ada, 3)))

  await deleteDay(grace, 1)
  await expect(announcement(ada)).toHaveText('The day was deleted, so it was not moved.')
  await mouse.up()

  await expect(days(ada)).toHaveCount(2)
  await expect(stopsInIdeas(ada)).toHaveText(['Stop 1'])
  await expect(ada.getByRole('alert')).toHaveCount(0)
})

test('a day is added anywhere, and the dates follow', async ({ browser, server }) => {
  const [ada, grace] = await openTripWithStops(browser, server)

  await changeDay(ada, 2, 'Add a day before')
  await expect(announcement(ada)).toHaveText('Added Day 2.')
  await addDay(ada).click()
  await expect(announcement(ada)).toHaveText('Added Day 5.')
  await expect(day(ada, 5)).toBeInViewport({ ratio: 1 })

  for (const page of [ada, grace]) {
    await expect(days(page)).toHaveCount(5)
    for (const [number, stops] of [
      [1, ['Stop 1']],
      [2, []],
      [3, ['Stop 2']],
      [5, []],
    ] as const) {
      await expect(stopsOn(page, number)).toHaveText(stops)
    }
    await expect(day(page, 5)).toContainText('Wed, May 5')
    await expect(page.getByText('Lisbon, May 1 – 5, 2027')).toBeVisible()
  }
})

test('the stops of a deleted day are in Ideas until Undo puts them back', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  await addStop(ada, 2, 'Another')
  await expect(ideas(ada)).toBeVisible()
  await expect(stopsInIdeas(ada)).toHaveCount(0)

  await deleteDay(ada, 2)
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Stop 2', 'Another'])
    await expect(days(page)).toHaveCount(2)
    await expect(day(page, 2)).toContainText('May 2')
    await expect(stopsOn(page, 2)).toHaveText(['Stop 3'])
  }
  await expect(ada.getByText('Deleted Day 2. Its stops are in Ideas.')).toBeVisible()
  await expect(ada.getByText(KEPT_IN_HISTORY)).toBeVisible()
  await expect(undo(grace)).toHaveCount(0)

  // Stops in Ideas can be changed and deleted, too.
  await openStop(ada, 'Stop 2')
  await ada.getByLabel('Notes').fill('Changed in Ideas')
  await save(ada)
  await expect(stopsInIdeas(grace)).toContainText(['Changed in Ideas'])

  await undo(ada).click()
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveCount(0)
    await expect(days(page)).toHaveCount(3)
    await expect(stopsOn(page, 2)).toContainText(['Changed in Ideas', 'Another'])
  }
  await expect(undo(ada)).toHaveCount(0)
})

test('a viewer sees Ideas but cannot change days or the trip', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const viewerEmail = newEmail()
  const viewer = await openBrowser(browser, server, viewerEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, viewerEmail, 'viewer')
  for (const page of [ada, viewer]) await page.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Belém Tower')
  await expect(stopsOn(viewer, 1)).toHaveText(['Belém Tower'])

  await deleteDay(ada, 1)

  await expect(stopsInIdeas(viewer)).toHaveText(['Belém Tower'])
  await expect(days(viewer)).toHaveCount(2)
  await expect(viewer.getByRole('button')).toHaveCount(0)
})

test('a day is deleted and restored from the keyboard', async ({ browser, server }) => {
  const [ada] = await openTripWithStops(browser, server)
  await ada.getByRole('button', { name: 'Options for Day 2' }).focus()
  await ada.keyboard.press('Enter')
  await expect(ada.getByRole('menuitem', { name: 'Add a day before' })).toBeFocused()
  await ada.keyboard.press('ArrowDown')
  await expect(ada.getByRole('menuitem', { name: 'Delete day' })).toBeFocused()
  await ada.keyboard.press('Enter')

  await expect(undo(ada)).toBeFocused()
  await ada.keyboard.press('Enter')
  await expectDays(ada, 'Stop 1', 'Stop 2', 'Stop 3')
  await expect(handle(ada, 'Day 2')).toBeFocused()
})

test('a stop that someone adds offline to a deleted day is in Ideas, and Undo puts it back', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  await expect(connection(grace)).toHaveText('Online')
  await grace.context().setOffline(true)
  await expect(connection(grace)).toHaveText('Offline')
  await addStop(grace, 2, 'Added offline')
  await expect(stopsOn(grace, 2)).toHaveText(['Stop 2', 'Added offline'])

  await deleteDay(ada, 2)
  await expect(stopsInIdeas(ada)).toHaveText(['Stop 2'])
  await grace.context().setOffline(false)

  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Stop 2', 'Added offline'])
    await expect(days(page)).toHaveCount(2)
  }
  await undo(ada).click()
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 2)).toHaveText(['Stop 2', 'Added offline'])
    await expect(stopsInIdeas(page)).toHaveCount(0)
  }
})

test('all days can be deleted, and a day added again', async ({ browser, server }) => {
  const [ada, grace] = await openTripWithStops(browser, server)
  for (const left of [2, 1, 0]) {
    await deleteDay(ada, 1)
    await expect(days(ada)).toHaveCount(left)
  }
  await expect(stopsInIdeas(grace)).toHaveText(['Stop 1', 'Stop 2', 'Stop 3'])
  // An Undo is for the last thing that was deleted.
  await deleteStop(ada, 'Stop 1')
  await expect(ada.getByText('Deleted Stop 1')).toBeVisible()

  await addDay(ada).click()
  for (const page of [ada, grace]) await expect(day(page, 1)).toContainText('Sat, May 1')
})

test('the limit on days is explained before it is reached', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  await ada.goto(`/trips/${await createTrip(ada, 'Around the world', 54)}`)
  await expect(days(ada)).toHaveCount(54)
  await expect(ada.getByText('of 60 days')).toHaveCount(0)

  await addDay(ada).click()
  await expect(ada.getByText('This trip has 55 of 60 days.')).toBeVisible()
  for (let count = 56; count <= 60; count += 1) {
    await addDay(ada).click()
    await expect(days(ada)).toHaveCount(count)
  }

  await expect(ada.getByText('This trip has 60 days, and that is the limit.')).toBeVisible()
  await expect(addDay(ada)).toBeDisabled()
  await ada.getByRole('button', { name: 'Options for Day 60' }).click()
  await expect(ada.getByRole('menuitem', { name: 'Add a day before' })).toBeDisabled()
  await ada.keyboard.press('Escape')

  await deleteDay(ada, 60)
  await expect(undo(ada)).toBeEnabled()
  await addDay(ada).click()
  await expect(days(ada)).toHaveCount(60)
  await expect(undo(ada)).toBeDisabled()
})
