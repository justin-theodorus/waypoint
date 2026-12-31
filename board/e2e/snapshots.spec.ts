import { replicaOf, SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import { addStop, connection, createTrip, newEmail, openBrowser, signIn, stopsOn } from './trips.ts'

test('a trip with a long history opens from a snapshot', async ({ browser, server }) => {
  const adaEmail = newEmail()
  const ada = await openBrowser(browser, server, adaEmail)
  const tripId = await createTrip(ada)
  await server.addLongHistory(tripId, adaEmail, 'Belém Tower')
  const link = await SyncLink.of(ada.context())

  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower'])
  expect(link.snapshotCount()).toBe(1)
  expect(link.received()).toHaveLength(0)

  // The copy in the browser starts from the snapshot too, and does not ask for it again.
  await link.cut()
  await ada.reload()
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower'])
  await addStop(ada, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower', 'Alfama'])
  link.clear()
  link.restore()
  await expect(connection(ada)).toHaveText('Online')
  expect(link.acknowledged()).toHaveLength(2)
  expect(link.snapshotCount()).toBe(0)
  expect(link.received()).toHaveLength(0)
})

test('changes made offline survive catching up from a snapshot', async ({ browser, server }) => {
  const adaEmail = newEmail()
  const ada = await openBrowser(browser, server, adaEmail)
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await addStop(ada, 2, 'Sent')
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await addStop(ada, 2, 'Pending')
  await expect(stopsOn(ada, 2)).toHaveText(['Sent', 'Pending'])

  await server.addLongHistory(tripId, adaEmail, 'Belém Tower')
  link.clear()
  link.restore()
  await expect(connection(ada)).toHaveText('Online')

  expect(link.snapshotCount()).toBe(1)
  expect(link.sent()).toHaveLength(2)
  await expect(stopsOn(ada, 1)).toHaveText(['Belém Tower'])
  await expect(stopsOn(ada, 2)).toHaveText(['Sent', 'Pending'])
  await ada.reload()
  await expect(connection(ada)).toHaveText('Online')
  await addStop(ada, 2, 'After the reload')
  await expect(connection(ada)).toHaveText('Online')

  const elsewhere = await browser.newContext({ baseURL: server.url })
  await signIn(elsewhere, server, await server.createUser(adaEmail))
  const other = await elsewhere.newPage()
  await other.goto(`/trips/${tripId}`)
  await expect(stopsOn(other, 1)).toHaveText(['Belém Tower'])
  await expect(stopsOn(other, 2)).toHaveText(['Sent', 'Pending', 'After the reload'])
})

// Text, because these tests are not compiled for a browser. As in a version without shared tabs.
const KEEP_TO_ITSELF = `
  delete Navigator.prototype.locks
  window.BroadcastChannel = class extends EventTarget {
    postMessage() {}
    close() {}
  }
`

test('a tab with an old copy carries on from the snapshot of another tab', async ({
  browser,
  server,
}) => {
  const adaEmail = newEmail()
  const ada = await openBrowser(browser, server, adaEmail)
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  const old = await ada.context().newPage()
  await old.addInitScript(KEEP_TO_ITSELF)
  let isDown = false
  await old.routeWebSocket('**/api/sync', async (socket) => {
    if (isDown) await socket.close()
    else socket.connectToServer()
  })
  await old.goto(`/trips/${tripId}`)
  await expect(connection(old)).toHaveText('Online')
  isDown = true
  await old.evaluate('window.dispatchEvent(new Event("offline"))')
  await expect(connection(old)).toHaveText('Offline')

  await server.addLongHistory(tripId, adaEmail, 'Belém Tower')
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  expect(link.snapshotCount()).toBe(1)
  // It comes after a stop that is only in the snapshot.
  await addStop(ada, 1, 'New tab')
  await expect(connection(ada)).toHaveText('Online')
  await expect(stopsOn(old, 1)).toHaveCount(0)
  await addStop(old, 1, 'Old tab')

  await expect(stopsOn(old, 1)).toHaveCount(3)
  await expect(old.getByRole('alert').filter({ hasText: 'could not be saved' })).toHaveCount(0)
  isDown = false
  await expect(connection(old)).toHaveText('Online')
  for (const page of [ada, old]) {
    await expect(stopsOn(page, 1).filter({ hasText: 'Old tab' })).toHaveCount(1)
    await expect(stopsOn(page, 1).filter({ hasText: 'New tab' })).toHaveCount(1)
  }
  const replica = replicaOf(link.sent()[0])
  const stored = await server.storedOperations(tripId)
  expect(stored.filter((id) => replicaOf(id) === replica).toSorted()).toEqual(
    [1, 2, 3, 4].map((seq) => `${replica} ${seq}`),
  )
})

// Text, because these tests are not compiled for a browser.
const DOWNGRADE_STORAGE = `(async () => {
  const done = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const names = ['replica', 'operations', 'pending', 'roles']
  const before = await done(indexedDB.open('waypoint'))
  const reading = before.transaction(names)
  const saved = await Promise.all(names.map(async (name) => {
    const store = reading.objectStore(name)
    const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())])
    return keys.map((key, index) => [key, values[index]])
  }))
  before.close()
  await done(indexedDB.deleteDatabase('waypoint'))
  const opening = indexedDB.open('waypoint', 2)
  opening.onupgradeneeded = () => names.forEach((name, index) => {
    const store = opening.result.createObjectStore(name)
    for (const [key, value] of saved[index]) store.put(value, key)
  })
  const after = await done(opening)
  after.close()
})()`

test('a copy saved before there were snapshots is kept', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const tripId = await createTrip(ada)
  const link = await SyncLink.of(ada.context())
  await ada.goto(`/trips/${tripId}`)
  await expect(connection(ada)).toHaveText('Online')
  await link.cut()
  await addStop(ada, 1, 'Pending')
  await expect(stopsOn(ada, 1)).toHaveText(['Pending'])

  // A page of the same site that does not use the database.
  await ada.goto('/api/me')
  await ada.evaluate(DOWNGRADE_STORAGE)
  await ada.goto(`/trips/${tripId}`)

  await expect(stopsOn(ada, 1)).toHaveText(['Pending'])
  link.restore()
  await expect.poll(link.acknowledged).toHaveLength(2)
})
