import { getMembers, type Role, type User } from '@/api'

/** The members that this user can link a traveller to. */
export interface LinkableMembers {
  readonly members: readonly User[]
  /** Whether these are all members of the trip. */
  readonly isEveryone: boolean
}

/** The server lists the members, with their emails, for the owner only. */
export async function getLinkableMembers(
  tripId: string,
  user: User,
  role: Role,
): Promise<LinkableMembers> {
  if (role !== 'owner') return onlyYourself(user)
  return { members: await getMembers(tripId), isEveryone: true }
}

/** What works without a connection too. */
export const onlyYourself = (user: User): LinkableMembers => ({
  members: [user],
  isEveryone: false,
})
