import { expect, test } from './test.ts'

const DATABASE_NAMES = 'indexedDB.databases().then((all) => all.map(({ name }) => name))'

test('the benchmark merges a large offline session and shows the time and the settings', async ({
  page,
}) => {
  test.slow()
  // Also in a browser that has the app, whose service worker answers for its other pages.
  await page.goto('/')
  await page.evaluate('navigator.serviceWorker.ready')
  await page.goto('/benchmark.html')
  await expect(page.getByLabel('Operations on the trip')).toHaveValue('10000')
  await expect(page.getByLabel('Offline operations')).toHaveValue('1000')
  await page.getByLabel('Runs').fill('2')
  await page.getByRole('button', { name: 'Start' }).click()

  const result = page.getByRole('region', { name: 'Result' })
  await expect(result).toBeVisible({ timeout: 60_000 })
  await expect(result.getByText(/^\d+ ms$/).first()).toBeVisible()
  await expect(result).toContainText(/Each run\s*\d+ ms, \d+ ms/)
  const settings = page.getByRole('region', { name: 'Settings' })
  await expect(settings).toContainText('10,000')
  await expect(settings).toContainText('1,000')
  await expect(settings).toContainText(await page.evaluate<string>('navigator.userAgent'))
  // It leaves nothing behind, and the user's own trips alone.
  expect(await page.evaluate(DATABASE_NAMES)).not.toContain('waypoint-benchmark')
})
