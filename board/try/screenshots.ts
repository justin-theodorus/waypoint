import { fileURLToPath } from 'node:url'
import {
  type Browser,
  type BrowserContextOptions,
  devices,
  expect,
  type Locator,
  type Page,
  test,
} from '@playwright/test'
import { day, stopsInIdeas, stopsOn } from '../e2e/trips.ts'
import { openSampleTrip, signInAs } from './stack.ts'

// Wide enough for Ideas and every day of the sample trip.
const LAPTOP = { viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 }
const MAP_TIMEOUT_MS = 30_000
// The page does not say when it has drawn the tiles.
const MAP_DRAWING_MS = 5_000

const save = (page: Page, file: string) =>
  page.screenshot({
    path: fileURLToPath(new URL(`../../docs/images/${file}`, import.meta.url)),
    animations: 'disabled',
  })

async function open(
  browser: Browser,
  name: string,
  options: BrowserContextOptions = LAPTOP,
): Promise<Page> {
  const page = await signInAs(browser, name, options)
  await openSampleTrip(page)
  return page
}

/** On the right of it, where the name does not cover much. */
async function pointAt(page: Page, target: Locator) {
  const box = await target.boundingBox()
  if (!box) throw new Error('the element is not visible')
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.3, { steps: 5 })
}

test('the plan, with others on the trip', async ({ browser }) => {
  const ada = await open(browser, 'ada')
  const grace = await open(browser, 'grace')
  const mary = await open(browser, 'mary')
  await pointAt(grace, stopsOn(grace, 2).nth(1))
  await pointAt(mary, stopsInIdeas(mary).first())
  await expect(ada.getByTestId('pointer')).toHaveCount(2)
  await save(ada, 'plan.png')
})

test('the plan on a phone', async ({ browser }) => {
  const { defaultBrowserType: _, ...phone } = devices['iPhone 15']
  const ada = await open(browser, 'ada', phone)
  await day(ada, 1).scrollIntoViewIfNeeded()
  await save(ada, 'phone.png')
})

test('the map', async ({ browser }) => {
  const ada = await open(browser, 'ada')
  const tiles = ada.waitForResponse((response) => response.url().endsWith('.pbf'), {
    timeout: MAP_TIMEOUT_MS,
  })
  await ada.getByRole('tab', { name: 'Map' }).click()
  await tiles
  await ada.waitForTimeout(MAP_DRAWING_MS)
  await save(ada, 'map.jpg')
})

test('the expenses', async ({ browser }) => {
  const ada = await open(browser, 'ada')
  await ada.getByRole('tab', { name: 'Expenses' }).click()
  await expect(ada.getByText('Flat for three nights')).toBeVisible()
  await save(ada, 'expenses.png')
})
