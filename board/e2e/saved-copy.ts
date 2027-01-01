import type { Page } from '@playwright/test'
import { type Operation, operationFromJson, operationToJson, Replica } from '@waypoint/core'

// Text, because these tests are not compiled for a browser.
const COUNT_SAVED = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const database = opening.result
    // Everything that is kept by user and trip, except what was not accepted.
    const names = [...database.objectStoreNames].filter((name) => name !== 'notAccepted')
    const reading = database.transaction(names)
    const requests = names.map((name) => reading.objectStore(name).getAllKeys())
    reading.oncomplete = () => {
      database.close()
      const keys = requests.flatMap(({ result }) => result)
      resolve(keys.filter((key) => Array.isArray(key) && key[1] === TRIP_ID).length)
    }
  }
})`

/** How much this browser has saved of a trip. */
export const countSaved = (page: Page, tripId: string) =>
  page.evaluate<number>(COUNT_SAVED.replace('TRIP_ID', JSON.stringify(tripId)))

const COUNT_IN_STORE = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const keys = opening.result.transaction(STORE).objectStore(STORE).getAllKeys()
    keys.onsuccess = () => {
      opening.result.close()
      resolve(keys.result.filter((key) => key[1] === TRIP_ID).length)
    }
  }
})`

const countInStore = (page: Page, tripId: string, store: string) =>
  page.evaluate<number>(
    COUNT_IN_STORE.replaceAll('STORE', JSON.stringify(store)).replace(
      'TRIP_ID',
      JSON.stringify(tripId),
    ),
  )

/** How many operations of a trip this browser has saved, or how many of them are pending. */
export const countOperations = (page: Page, tripId: string, store: 'operations' | 'pending') =>
  countInStore(page, tripId, store)

/** One if this browser has saved the names of the members of a trip, or else zero. */
export const countNames = (page: Page, tripId: string) => countInStore(page, tripId, 'memberNames')

const READ_COPY = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const reading = opening.result.transaction(['replica', 'operations'])
    const replica = reading.objectStore('replica').get('current')
    const operations = reading.objectStore('operations').getAll()
    reading.oncomplete = () => {
      opening.result.close()
      resolve({ replica: replica.result, operations: operations.result })
    }
  }
})`

/** The timestamp of every operation saved in this browser, by operation ID. Both are text. */
export async function savedTimestamps(page: Page): Promise<Record<string, string>> {
  const { operations } = await page.evaluate<{ operations: unknown[] }>(READ_COPY)
  return Object.fromEntries(
    operations
      .map(operationFromJson)
      .map(({ id, timestamp }) => [
        `${id.replicaId} ${id.seq}`,
        `${timestamp.wallMs} ${timestamp.counter}`,
      ]),
  )
}

const SAVE_PENDING = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const writing = opening.result.transaction(['operations', 'pending'], 'readwrite')
    for (const [key, value] of ENTRIES) {
      writing.objectStore('operations').add(value, key)
      writing.objectStore('pending').add(value, key)
    }
    writing.onerror = () => reject(writing.error)
    writing.oncomplete = () => {
      opening.result.close()
      resolve()
    }
  }
})`

/**
 * Make changes that the board has no controls for, on the only trip saved in this browser. They are
 * pending once the page is loaded again.
 */
export async function changeSavedCopy(
  page: Page,
  tripId: string,
  make: (replica: Replica) => void,
): Promise<void> {
  const saved = await page.evaluate<{
    replica: { id: string; userId: string }
    operations: unknown[]
  }>(READ_COPY)
  const { id, userId } = saved.replica
  const replica = new Replica(id, userId)
  replica.receive(saved.operations.map(operationFromJson))
  const before = replica.versionVector()
  make(replica)
  const entries = replica
    .missingFrom(before)
    .map((made: Operation) => [[userId, tripId, id, made.id.seq], operationToJson(made)])
  await page.evaluate(SAVE_PENDING.replace('ENTRIES', () => JSON.stringify(entries)))
}

const SAVE_NO_TRIPS = `new Promise((resolve, reject) => {
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const writing = opening.result.transaction(['user', 'trips'], 'readwrite')
    const user = writing.objectStore('user').get('current')
    user.onsuccess = () => writing.objectStore('trips').put([], user.result.id)
    writing.onerror = () => reject(writing.error)
    writing.oncomplete = () => {
      opening.result.close()
      resolve()
    }
  }
})`

/** Have this browser remember an empty list of trips, although it has copies of some. */
export const saveEmptyList = (page: Page) => page.evaluate(SAVE_NO_TRIPS)

const STORES_SINCE = {
  3: ['snapshots'],
  4: ['snapshots', 'user', 'trips'],
  5: ['snapshots', 'user', 'trips', 'notAccepted'],
  6: ['snapshots', 'user', 'trips', 'notAccepted', 'memberNames'],
}

const GO_BACK = `new Promise((resolve, reject) => {
  const names = ['replica', 'operations', 'pending', 'roles', ...LATER]
  const opening = indexedDB.open('waypoint')
  opening.onerror = () => reject(opening.error)
  opening.onsuccess = () => {
    const reading = opening.result.transaction(names)
    const saved = names.map((name) => ({
      name,
      keys: reading.objectStore(name).getAllKeys(),
      values: reading.objectStore(name).getAll(),
    }))
    reading.oncomplete = () => {
      opening.result.close()
      const deleting = indexedDB.deleteDatabase('waypoint')
      deleting.onerror = deleting.onblocked = () => reject(new Error('it is still in use'))
      deleting.onsuccess = () => write(saved)
    }
  }
  function write(saved) {
    const creating = indexedDB.open('waypoint', VERSION)
    creating.onerror = () => reject(creating.error)
    creating.onupgradeneeded = () => {
      for (const { name, keys, values } of saved) {
        const store = creating.result.createObjectStore(name)
        keys.result.forEach((key, index) => store.put(values.result[index], key))
      }
    }
    creating.onsuccess = () => {
      creating.result.close()
      resolve()
    }
  }
})`

/** Save the same as an earlier version of the app did. No page may use the database now. */
export const goBackToVersion = (page: Page, version: keyof typeof STORES_SINCE) =>
  page.evaluate(
    GO_BACK.replace('LATER', JSON.stringify(STORES_SINCE[version])).replace(
      'VERSION',
      String(version),
    ),
  )

const READ_BROWSER = `(async () => {
  const settle = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const stores = {}
  for (const { name } of await indexedDB.databases()) {
    const database = await settle(indexedDB.open(name))
    for (const store of database.objectStoreNames) {
      const reading = database.transaction(store).objectStore(store)
      const [keys, values] = await Promise.all([
        settle(reading.getAllKeys()), settle(reading.getAll()),
      ])
      stores[name + ' ' + store] = keys.map((key, index) => [key, values[index]])
    }
    database.close()
  }
  const cached = []
  for (const name of await caches.keys()) {
    const cache = await caches.open(name)
    cached.push(...(await cache.keys()).map(({ url }) => url))
  }
  return {
    stores,
    cached,
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    cookies: document.cookie,
    address: location.href,
  }
})()`

/** Everything that a page of Waypoint can find in this browser. */
export const readBrowser = (page: Page) =>
  page.evaluate<{
    /** The entries of every store in every database. */
    stores: Record<string, [key: unknown, value: unknown][]>
    /** The addresses of what the service worker keeps. */
    cached: string[]
    local: [string, string][]
    session: [string, string][]
    cookies: string
    address: string
  }>(READ_BROWSER)
