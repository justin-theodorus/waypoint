import type { Locator, Page } from '@playwright/test'
import { expect, test } from './test.ts'
import {
  addStop,
  createTrip,
  day,
  newEmail,
  openBrowser,
  openSharedTrip,
  stopsOn,
} from './trips.ts'

const handle = (page: Page, name: string) => page.getByRole('button', { name: `Move ${name}` })

const announcement = (page: Page) => page.getByRole('status', { name: 'Moves' })

async function centre(target: Locator) {
  const box = await target.boundingBox()
  if (!box) throw new Error('the element is not visible')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, bottom: box.y + box.height }
}

interface Point {
  x: number
  y: number
}

/** A mouse or a finger. */
interface Pointer {
  down(at: Point): Promise<void>
  move(to: Point): Promise<void>
  up(): Promise<void>
}

const mouseOf = ({ mouse }: Page): Pointer => ({
  down: async ({ x, y }) => {
    await mouse.move(x, y)
    await mouse.down()
  },
  move: ({ x, y }) => mouse.move(x, y, { steps: 5 }),
  up: () => mouse.up(),
})

async function fingerOn(page: Page): Promise<Pointer> {
  const session = await page.context().newCDPSession(page)
  const send = async (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Point[]) => {
    await session.send('Input.dispatchTouchEvent', { type, touchPoints })
  }
  return {
    down: (at) => send('touchStart', [at]),
    move: (to) => send('touchMove', [to]),
    up: () => send('touchEnd', []),
  }
}

async function pickUp(page: Page, pointer: Pointer, name: string) {
  // For some milliseconds after a drop, the library does not start another drag.
  await expect(async () => {
    const { x, y } = await centre(handle(page, name))
    await pointer.down({ x, y })
    await pointer.move({ x: x + 10, y })
    try {
      await expect(announcement(page)).toHaveText(/^(Picked up|Day)/, { timeout: 500 })
    } catch (error) {
      await pointer.up()
      throw error
    }
  }).toPass()
}

async function drag(page: Page, pointer: Pointer, name: string, to: Point) {
  await pickUp(page, pointer, name)
  await pointer.move(to)
  await pointer.up()
}

/** Keep what this page changes from the server until the returned function is called. */
async function holdChanges(page: Page): Promise<() => void> {
  const releases: (() => void)[] = []
  let isHolding = true
  await page.routeWebSocket('**/api/sync', (socket) => {
    const upstream = socket.connectToServer()
    socket.onMessage((message) => {
      const isChange = message.toString().includes('"type":"ops"')
      if (isChange && isHolding) releases.push(() => upstream.send(message))
      else upstream.send(message)
    })
  })
  return () => {
    isHolding = false
    for (const release of releases) release()
  }
}

test('a stop is dragged with the mouse within a day and to another day', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const name of ['First', 'Second', 'Third']) await addStop(ada, 1, name)
  await addStop(ada, 2, 'Sintra')
  await expect(stopsOn(grace, 2)).toHaveText(['Sintra'])

  const third = await centre(stopsOn(ada, 1).nth(2))
  await drag(ada, mouseOf(ada), 'First', { x: third.x, y: third.bottom })
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Second', 'Third', 'First'])
  }
  await expect(announcement(ada)).toHaveText('Dropped First on day 1, position 3 of 3.')

  const sintra = await centre(stopsOn(ada, 2).first())
  await drag(ada, mouseOf(ada), 'Third', { x: sintra.x, y: sintra.y - 10 })
  const emptyDay = await centre(day(ada, 3))
  await drag(ada, mouseOf(ada), 'First', emptyDay)
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Second'])
    await expect(stopsOn(page, 2)).toHaveText(['Third', 'Sintra'])
    await expect(stopsOn(page, 3)).toHaveText(['First'])
  }
})

test('a drag shows where the stop lands, and Escape puts it back', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'First')
  await addStop(ada, 1, 'Second')
  await expect(stopsOn(grace, 1)).toHaveText(['First', 'Second'])
  const mouse = mouseOf(ada)

  await pickUp(ada, mouse, 'First')
  await mouse.move(await centre(day(ada, 2)))
  await expect(day(ada, 2).getByTestId('landing')).toBeVisible()
  // Changes by others keep arriving during a drag.
  await addStop(grace, 1, 'Meanwhile')
  await expect(stopsOn(ada, 1)).toHaveText(['First', 'Second', 'Meanwhile'])
  await ada.keyboard.press('Escape')
  await mouse.up()

  await expect(ada.getByTestId('landing')).toHaveCount(0)
  await expect(announcement(ada)).toContainText('First is back on day 1, position 1 of 3')
  await expect(stopsOn(ada, 1)).toHaveText(['First', 'Second', 'Meanwhile'])
})

test('a stop is dragged by touch, also to a day that is off the screen', async ({
  browser,
  server,
}) => {
  const ada = await openBrowser(browser, server, newEmail(), {
    hasTouch: true,
    isMobile: true,
    viewport: { width: 700, height: 900 },
  })
  await ada.goto(`/trips/${await createTrip(ada)}`)
  for (const name of ['First', 'Second']) await addStop(ada, 1, name)
  const finger = await fingerOn(ada)

  const second = await centre(stopsOn(ada, 1).nth(1))
  await drag(ada, finger, 'First', { x: second.x, y: second.bottom })
  await expect(stopsOn(ada, 1)).toHaveText(['Second', 'First'])

  await drag(ada, finger, 'Second', await centre(day(ada, 2)))
  await expect(stopsOn(ada, 1)).toHaveText(['First'])
  await expect(stopsOn(ada, 2)).toHaveText(['Second'])

  // At the edge of the screen, the days scroll under the finger.
  await pickUp(ada, finger, 'First')
  await finger.move({ x: 690, y: second.y })
  await expect(day(ada, 3).getByTestId('landing')).toBeVisible()
  await finger.up()
  await expect(stopsOn(ada, 3)).toHaveText(['First'])
})

test('a stop is moved from the keyboard, with announcements', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const name of ['First', 'Second', 'Third']) await addStop(ada, 1, name)
  await addStop(ada, 2, 'Sintra')
  await expect(handle(ada, 'First')).toHaveAccessibleDescription(/Press Space to pick up/)

  await handle(ada, 'First').focus()
  await ada.keyboard.press('Space')
  await expect(announcement(ada)).toContainText('Picked up First. Day 1, position 1 of 3')
  await ada.keyboard.press('ArrowDown')
  await expect(announcement(ada)).toHaveText('Day 1, position 2 of 3.')
  await ada.keyboard.press('Space')
  await expect(announcement(ada)).toHaveText('Dropped First on day 1, position 2 of 3.')
  await expect(stopsOn(ada, 1)).toHaveText(['Second', 'First', 'Third'])
  await expect(handle(ada, 'First')).toBeFocused()

  await ada.keyboard.press('Enter')
  await ada.keyboard.press('ArrowRight')
  await expect(announcement(ada)).toHaveText('Day 2, position 2 of 2.')
  await ada.keyboard.press('ArrowUp')
  await ada.keyboard.press('Enter')
  await expect(announcement(ada)).toHaveText('Dropped First on day 2, position 1 of 2.')
  await expect(handle(ada, 'First')).toBeFocused()
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Second', 'Third'])
    await expect(stopsOn(page, 2)).toHaveText(['First', 'Sintra'])
  }

  await ada.keyboard.press('Space')
  await ada.keyboard.press('ArrowLeft')
  await ada.keyboard.press('Escape')
  await expect(announcement(ada)).toHaveText('First is back on day 2, position 1 of 2.')
  await expect(stopsOn(ada, 2)).toHaveText(['First', 'Sintra'])
  await expect(handle(ada, 'First')).toBeFocused()

  // Screen readers can send a click instead of a key.
  await handle(ada, 'First').dispatchEvent('click')
  await ada.keyboard.press('ArrowDown')
  await handle(ada, 'First').dispatchEvent('click')
  await expect(stopsOn(ada, 2)).toHaveText(['Sintra', 'First'])
})

test('a stop that was picked up but not moved stays where someone else moves it', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addStop(ada, 1, 'First')
  await expect(stopsOn(grace, 1)).toHaveText(['First'])
  await handle(ada, 'First').focus()
  await ada.keyboard.press('Space')

  await handle(grace, 'First').focus()
  for (const key of ['Space', 'ArrowRight', 'Space']) await grace.keyboard.press(key)
  await expect(stopsOn(ada, 2)).toHaveText(['First'])
  await expect(handle(ada, 'First')).toBeFocused()
  await ada.keyboard.press('Space')

  await expect(announcement(ada)).toHaveText('Dropped First on day 2, position 1 of 1.')
  await expect(stopsOn(ada, 2)).toHaveText(['First'])
})

test('two people move the same stop at once and end with one copy', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 1, 'Belém Tower')
  await addStop(ada, 1, 'Sintra')
  const releaseAda = await holdChanges(ada)
  const releaseGrace = await holdChanges(grace)
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(stopsOn(page, 1)).toHaveText(['Belém Tower', 'Sintra'])
  }

  await drag(ada, mouseOf(ada), 'Belém Tower', await centre(day(ada, 2)))
  await handle(grace, 'Belém Tower').focus()
  for (const key of ['Space', 'ArrowRight', 'ArrowRight', 'Space']) await grace.keyboard.press(key)
  await expect(stopsOn(ada, 2)).toHaveText(['Belém Tower'])
  await expect(stopsOn(grace, 3)).toHaveText(['Belém Tower'])
  releaseAda()
  releaseGrace()

  // The later move wins.
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Sintra'])
    await expect(stopsOn(page, 2)).toHaveCount(0)
    await expect(stopsOn(page, 3)).toHaveText(['Belém Tower'])
  }
})

test('a move goes on when someone else changes the days, unless they delete the stop', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  const errors: Error[] = []
  ada.on('pageerror', (error) => errors.push(error))
  for (const name of ['First', 'Second']) await addStop(ada, 1, name)
  await addStop(ada, 2, 'Sintra')
  await expect(stopsOn(grace, 2)).toHaveText(['Sintra'])
  await handle(ada, 'First').focus()
  await ada.keyboard.press('Space')
  await ada.keyboard.press('ArrowRight')

  // The stop it would have followed goes away.
  await deleteStop(grace, 'Sintra')
  await expect(stopsOn(ada, 2)).toHaveCount(0)
  await ada.keyboard.press('Space')
  await expect(stopsOn(grace, 2)).toHaveText(['First'])

  const mouse = mouseOf(ada)
  const target = await centre(day(ada, 3))
  await pickUp(ada, mouse, 'Second')
  await mouse.move(target)
  await deleteStop(grace, 'Second')
  await expect(announcement(ada)).toHaveText('Second is no longer on a day, so it was not moved.')
  await mouse.up()

  await expect(stopsOn(ada, 1)).toHaveCount(0)
  await expect(stopsOn(ada, 3)).toHaveCount(0)
  await drag(ada, mouse, 'First', target)
  await expect(stopsOn(grace, 3)).toHaveText(['First'])
  expect(errors).toEqual([])
})

async function deleteStop(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).click()
  await page.getByRole('button', { name: 'Delete stop' }).click()
}
