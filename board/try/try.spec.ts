import { expect, test } from '@playwright/test'
import { addStop, connection, stopsOn } from '../e2e/trips.ts'
import { compose, openSampleTrip, signInAs, startAgain, urlOf } from './stack.ts'

test('sample people sign in with a code and edit the sample trip together', async ({ browser }) => {
  const ada = await signInAs(browser, 'ada')
  const grace = await signInAs(browser, 'grace')
  await openSampleTrip(ada)
  await openSampleTrip(grace)
  await expect(stopsOn(ada, 1)).toHaveCount(3)
  await expect(
    ada.getByRole('list', { name: 'On this trip now' }).getByRole('listitem'),
  ).toHaveText(['You', 'grace'])

  await addStop(ada, 1, 'Ice cream')

  await expect(stopsOn(grace, 1).filter({ hasText: 'Ice cream' })).toBeVisible()
})

test('someone who may only look sees the trip', async ({ browser }) => {
  const vera = await signInAs(browser, 'vera')
  await openSampleTrip(vera)

  await expect(vera.getByText('You can follow this trip, but not change it.')).toBeVisible()
})

test('starting a second time keeps what people did', async ({ browser }) => {
  const mary = await signInAs(browser, 'mary')
  await openSampleTrip(mary)
  await addStop(mary, 2, 'Coffee by the river')
  await expect(stopsOn(mary, 2)).toHaveCount(4)
  await expect(connection(mary)).toHaveText('Online')
  const stops = await stopsOn(mary, 2).allTextContents()
  // Also without its containers, as after an update of Waypoint.
  await compose('down')
  await startAgain()

  const again = await signInAs(browser, 'mary')
  await expect(again.getByRole('listitem')).toHaveCount(1)
  await openSampleTrip(again)
  await expect(stopsOn(again, 2)).toHaveText(stops)
})

test('the trip opens without a connection', async ({ browser }) => {
  const grace = await signInAs(browser, 'grace')
  await openSampleTrip(grace)
  await grace.evaluate('navigator.serviceWorker.ready.then(() => true)')

  await grace.context().setOffline(true)
  await grace.reload()

  await expect(connection(grace)).toHaveText('Offline')
  await expect(stopsOn(grace, 3)).not.toHaveCount(0)
})

test('browsers keep only the files whose name changes with their content', async ({ request }) => {
  const url = await urlOf('proxy', 80)
  const cacheOf = async (path: string) => {
    const response = await request.get(`${url}${path}`)
    expect(response.status(), path).toBe(200)
    return response.headers()['cache-control']
  }

  const page = await (await request.get(`${url}/trips/any`)).text()
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1]
  expect(await cacheOf(script ?? 'no script')).toContain('immutable')
  for (const path of ['/', '/trips/any', '/index.html', '/sw.js', '/manifest.webmanifest']) {
    expect(await cacheOf(path), path).toBe('no-cache')
  }

  const missing = await request.get(`${url}/assets/missing.js`)
  expect(missing.status()).toBe(404)
  expect(missing.headers()['cache-control']).toBeUndefined()
  expect((await request.get(`${url}/api/missing`)).status()).toBe(404)
})

test('only this machine can reach it, and the dashboards are there', async ({ request }) => {
  const addresses = (await compose('ps', '--format', '{{.Ports}}')).match(/\S+->/g) ?? []
  expect(addresses).toHaveLength(2)
  for (const address of addresses) expect(address).toMatch(/^127\.0\.0\.1:/)

  const grafana = await urlOf('grafana', 3000)
  const dashboard = await request.get(`${grafana}/api/dashboards/uid/waypoint`)
  expect(dashboard.ok()).toBe(true)
})
