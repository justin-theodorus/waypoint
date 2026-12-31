import { operationToJson } from '@waypoint/core'
import type { Scenario } from '@/benchmark/scenario'
import { switchToEmptyBenchmarkDatabase } from '@/offline/database'
import { LocalTrip } from '@/offline/LocalTrip'
import { readServerMessage } from '@/trip/messages'

const TRIP_ID = 'benchmark'
const USER_ID = 'e5'

/** How long each step took, in milliseconds. */
export interface Timing {
  /** Reading and checking the message with the operations. */
  readonly read: number
  readonly merge: number
  /** Reading the merged trip for the page to show. */
  readonly show: number
  /** Until the operations are in IndexedDB. */
  readonly save: number
  /** All of the above. */
  readonly total: number
  /** Making the copy small again, which comes after it. */
  readonly compact: number
}

/**
 * Merge the offline session into a copy that has the rest of the trip, as TripSync does when a
 * message arrives. Throws if the result is not what it must be.
 */
export async function measureMerge({ history, offline, merged }: Scenario): Promise<Timing> {
  await switchToEmptyBenchmarkDatabase()
  const message = JSON.stringify({ type: 'ops', ops: offline.map(operationToJson) })
  const saved = await LocalTrip.open(TRIP_ID, USER_ID)
  await saved.receive({ snapshot: null, ops: history })
  await saved.compact()
  const local = await LocalTrip.open(TRIP_ID, USER_ID)
  local.trip()

  const started = performance.now()
  const received = readServerMessage(message)
  if (received.type !== 'ops') throw new Error('it is not a message with operations')
  const read = performance.now()
  const saving = local.receive({ snapshot: null, ops: received.ops })
  const taken = performance.now()
  const trip = local.trip()
  const shown = performance.now()
  if (!(await saving)) throw new Error('the operations were not saved')
  const done = performance.now()
  await local.compact()
  const compacted = performance.now()

  const reopened = await LocalTrip.open(TRIP_ID, USER_ID)
  for (const each of [trip, reopened.trip()]) {
    if (JSON.stringify(each) !== JSON.stringify(merged)) throw new Error('the trip is wrong')
  }
  await switchToEmptyBenchmarkDatabase()
  return {
    read: read - started,
    merge: taken - read,
    show: shown - taken,
    save: done - shown,
    total: done - started,
    compact: compacted - done,
  }
}
