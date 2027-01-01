import type { Operation } from '@waypoint/core'
import { comparePrecedence, idKey, operationFromJson } from '@waypoint/core'
import { getHistory, getMissingHistory } from '@/api'

// What someone may have made offline. Each request brings a hundred.
const MAX_LEFT_TO_ADD = 1_000

/** The part of a history that is loaded. */
export interface LoadedHistory {
  /** Newest first, with none missing between the first and the last. */
  readonly operations: readonly Operation[]
  readonly hasOlder: boolean
  /** What to leave out when asking the server for what came later. */
  readonly versionVector: Readonly<Record<string, number>>
}

export async function readNewest(tripId: string): Promise<LoadedHistory> {
  const page = await getHistory(tripId)
  return {
    operations: page.operations.map(operationFromJson),
    hasOlder: page.has_older,
    versionVector: page.version_vector ?? {},
  }
}

/** Add the page before what is loaded. */
export async function readOlder(tripId: string, loaded: LoadedHistory): Promise<LoadedHistory> {
  const oldest = loaded.operations.at(-1)
  if (!oldest) return loaded
  const page = await getHistory(tripId, idKey(oldest.id))
  const operations = merge(loaded.operations, page.operations.map(operationFromJson))
  return { ...loaded, operations, hasOlder: page.has_older }
}

/**
 * Add what came later, which can belong anywhere. If that is a lot, start again from the newest
 * page.
 */
export async function readMissing(tripId: string, loaded: LoadedHistory): Promise<LoadedHistory> {
  const answer = await getMissingHistory(tripId, loaded.versionVector)
  if (answer.left_count > MAX_LEFT_TO_ADD) return readNewest(tripId)
  const more = addMissing(loaded, answer.operations.map(operationFromJson))
  return answer.left_count > 0 ? readMissing(tripId, more) : more
}

function addMissing(loaded: LoadedHistory, missing: readonly Operation[]): LoadedHistory {
  const oldest = loaded.operations.at(-1)
  // Something may still be missing between an older one and the last that is loaded.
  const fitting = missing.filter((each) => !oldest || comparePrecedence(each, oldest) > 0)
  return {
    operations: merge(loaded.operations, fitting),
    hasOlder: loaded.hasOlder || fitting.length < missing.length,
    versionVector: missing.reduce<Record<string, number>>(
      (known, { id }) => ({ ...known, [id.replicaId]: Math.max(known[id.replicaId] ?? 0, id.seq) }),
      loaded.versionVector,
    ),
  }
}

/** Newest first. Some may be in both. */
function merge(loaded: readonly Operation[], more: readonly Operation[]): readonly Operation[] {
  const all = new Map([...loaded, ...more].map((each) => [idKey(each.id), each]))
  return [...all.values()].toSorted((a, b) => comparePrecedence(b, a))
}
