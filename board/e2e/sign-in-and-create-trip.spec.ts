import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'
import type { RunningServer } from './server.ts'
import { newEmail, openBrowser } from './trips.ts'

async function fillInTrip(page: Page, name: string) {
  await page.getByRole('button', { name: 'New trip' }).click()
  await page.getByLabel('Name').fill(name)
  await page.getByLabel('Destination').fill('Porto')
  await page.getByLabel('Start date').fill('2027-05-01')
  await page.getByLabel('Number of days').fill('2')
}

async function signIn(page: Page, server: RunningServer, email: string) {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Code').fill(await server.loggedCode(email))
  await page.getByRole('button', { name: 'Sign in' }).click()
}

test('a person signs in with a code and creates a trip', async ({ page, server }) => {
  await signIn(page, server, 'ada@example.com')
  await expect(page.getByText('You have no trips yet')).toBeVisible()

  await page.getByRole('button', { name: 'New trip' }).click()
  await page.getByLabel('Name').fill('Lisbon with friends')
  await page.getByLabel('Destination').fill('Lisbon')
  await page.getByLabel('Start date').fill('2027-05-01')
  await page.getByLabel('Number of days').fill('4')
  await page.getByRole('button', { name: 'Create trip' }).click()

  const trip = page.getByRole('listitem').filter({ hasText: 'Lisbon with friends' })
  await expect(trip).toContainText('May 1 – 4, 2027')
  await expect(trip).toContainText('Owner')

  await page.reload()
  await expect(trip).toBeVisible()
})

test('a wrong code can be corrected', async ({ page, server }) => {
  await page.goto('/')
  await page.getByLabel('Email').fill('grace@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  const code = await server.loggedCode('grace@example.com')
  const wrongCode = code.replace(/^./, (digit) => String((Number(digit) + 1) % 10))

  await page.getByLabel('Code').fill(wrongCode)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toContainText('wrong or no longer works')

  await page.getByLabel('Code').fill(`${code.slice(0, 4)} ${code.slice(4)}`)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'New trip' })).toBeVisible()
})

test('someone whose session has ended is asked to sign in again', async ({ page, server }) => {
  await signIn(page, server, 'katherine@example.com')
  await fillInTrip(page, 'Porto')
  await page.context().clearCookies()

  await page.getByRole('button', { name: 'Create trip' }).click()
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page.getByLabel('Email')).toHaveValue('katherine@example.com')
})

test('someone who created very many trips is told how long to wait', async ({
  browser,
  server,
}) => {
  const page = await openBrowser(browser, server, newEmail())
  await page.goto('/')
  await fillInTrip(page, 'One too many')
  const data = { name: 'Porto', destination: 'Porto', start_date: '2027-05-01', day_count: 1 }
  let answer = await page.request.post('/api/trips', { data })
  while (answer.ok()) answer = await page.request.post('/api/trips', { data })
  expect(answer.status()).toBe(429)

  await page.getByRole('button', { name: 'Create trip' }).click()

  await expect(page.getByRole('alert')).toHaveText(
    /^You have created many trips\. Try again in \d+ minutes\.$/,
  )
  await expect(page.getByLabel('Name')).toHaveValue('One too many')
})
