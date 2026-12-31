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
