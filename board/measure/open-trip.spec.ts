import { cpus, loadavg } from 'node:os'
import type { Browser } from '@playwright/test'
import type { RunningServer } from '../e2e/server.ts'
import { expect, test } from '../e2e/test.ts'
import { createTrip, newEmail, openBrowser } from '../e2e/trips.ts'

type Kind = 'planned' | 'added'

const RUNS = Number(process.env.WAYPOINT_RUNS ?? 3)
/** How many operations, and what kind of trip (server/simulation/long_trip.py). */
const TRIPS = (process.env.WAYPOINT_TRIPS ?? '10000 planned, 25000 planned, 25000 added')
  .split(',')
  .map((trip) => trip.trim().split(' ') as [string, Kind])
// Text, because this is not compiled for a browser.
const NEXT_FRAME = 'new Promise((done) => requestAnimationFrame(() => setTimeout(done)))'

interface Row {
  trip: string
  /** In a browser that has never seen the trip, until its stops are drawn and the page reacts. */
  'first time, ms': string
  /** In the same browser again, from its own copy. */
  'from the copy, ms': string
  /** The answer to GET /api/trips for someone with only this trip. */
  'list of trips, ms': string
}

test('how long a large trip takes to open', async ({ browser, server }) => {
  test.setTimeout(20 * 60_000)
  const load = loadavg()[0]?.toFixed(1)
  const rows: Row[] = []
  /* oxlint-disable no-console -- this is the result */
  for (const [operations, kind] of TRIPS) {
    const row = await measure(browser, server, kind, Number(operations))
    rows.push(row)
    console.log(Object.values(row).join(' | '))
  }

  console.table(rows)
  console.log(
    `Medians of ${RUNS} runs, with the fastest and the slowest. Chromium ${browser.version()}, ` +
      `${cpus()[0]?.model}, ${cpus().length} processors, load average ${load} before and ` +
      `${loadavg()[0]?.toFixed(1)} after. "added" has nothing but stops, which needs a changed app.`,
  )
})

async function measure(
  browser: Browser,
  server: RunningServer,
  kind: Kind,
  operations: number,
): Promise<Row> {
  const email = newEmail()
  const owner = await openBrowser(browser, server, email)
  const tripId = await createTrip(owner, 'Lisbon')
  await server.lengthenTrip(tripId, email, operations, kind)
  const first: number[] = []
  const again: number[] = []
  const lists: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const page = await openBrowser(browser, server, email)
    // Not the time that the app itself takes to load.
    await page.goto('/join')
    const isDrawn = async () => {
      await expect(page.locator('[data-stop]').first()).toBeVisible({ timeout: 0 })
      // Until then the page does not react.
      await page.evaluate(NEXT_FRAME)
    }
    first.push(await timed(() => page.goto(`/trips/${tripId}`).then(isDrawn)))
    await expect(page.getByRole('status', { name: 'Connection' })).toHaveText('Online', {
      timeout: 0,
    })
    again.push(await timed(() => page.reload().then(isDrawn)))
    lists.push(await timed(() => page.request.get('/api/trips')))
    await page.context().close()
  }
  return {
    trip: `${operations.toLocaleString('en')} ${kind}`,
    'first time, ms': summary(first),
    'from the copy, ms': summary(again),
    'list of trips, ms': summary(lists),
  }
}

async function timed(action: () => Promise<unknown>): Promise<number> {
  const started = performance.now()
  await action()
  return Math.round(performance.now() - started)
}

function summary(times: readonly number[]): string {
  const sorted = times.toSorted((a, b) => a - b)
  return `${sorted[Math.floor(sorted.length / 2)]} (${sorted[0]} to ${sorted.at(-1)})`
}
