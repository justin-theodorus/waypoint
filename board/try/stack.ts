import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { type Browser, type BrowserContextOptions, expect, type Page } from '@playwright/test'
import { connection } from '../e2e/trips.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const START_TIMEOUT_MS = 120_000

/** Runs docker compose on the stack that scripts/try-test.sh has started. */
export async function compose(...args: string[]): Promise<string> {
  const options = { cwd: root, timeout: START_TIMEOUT_MS, maxBuffer: 2 ** 26 }
  const { stdout } = await promisify(execFile)('docker', ['compose', ...args], options)
  return stdout.trim()
}

export const urlOf = async (service: string, port: number) =>
  `http://${await compose('port', service, String(port))}`

/** The command of README.md, without building again. */
export const startAgain = () => compose('up', '--detach', '--wait')

/** Sign in as README.md says, in a new browser, with the code from the log of the servers. */
export async function signInAs(
  browser: Browser,
  name: string,
  options: BrowserContextOptions = {},
): Promise<Page> {
  const email = `${name}@example.com`
  const codes = async () => {
    const log = await compose('logs', '--no-color', '--no-log-prefix', 'server')
    return [...log.matchAll(new RegExp(`Sign-in code for ${email}: (\\d+)`, 'g'))].map(
      ([, code]) => code ?? '',
    )
  }
  const before = new Set(await codes())
  const newCode = async () => (await codes()).find((code) => !before.has(code)) ?? ''

  const context = await browser.newContext({ baseURL: await urlOf('proxy', 80), ...options })
  const page = await context.newPage()
  // Containers that have just started can still interrupt a page that is loading.
  await expect(async () => {
    await page.goto('/')
  }).toPass()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page.getByLabel('Code')).toBeVisible()
  await expect.poll(newCode).not.toBe('')
  await page.getByLabel('Code').fill(await newCode())
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(sampleTrip(page)).toBeVisible()
  return page
}

const sampleTrip = (page: Page) => page.getByRole('link', { name: 'Lisbon with friends' })

export async function openSampleTrip(page: Page): Promise<void> {
  await sampleTrip(page).click()
  await expect(connection(page)).toHaveText('Online')
}
