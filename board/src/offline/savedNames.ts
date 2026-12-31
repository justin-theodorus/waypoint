import type { MemberName } from '@/api'
import { transact } from '@/offline/database'

/** Who was on a trip when this user last had a connection, or null if they never had one. */
export async function readNames(
  userId: string,
  tripId: string,
): Promise<readonly MemberName[] | null> {
  return transact(
    'relaxed',
    async (transaction) =>
      (await transaction.objectStore('memberNames').get([userId, tripId])) ?? null,
  )
}

export async function saveNames(
  userId: string,
  tripId: string,
  names: readonly MemberName[],
): Promise<void> {
  await transact('relaxed', (transaction) =>
    transaction.objectStore('memberNames').put(names, [userId, tripId]),
  )
}
