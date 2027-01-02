import { useEffect, useState } from 'react'
import {
  ApiError,
  changeRole,
  createInvite,
  getInvites,
  getMembers,
  type Invite,
  type InvitedRole,
  type Member,
  removeMember,
  revokeInvite,
} from '@/api'

export interface NewLink {
  readonly inviteId: string
  readonly url: string
}

interface Access {
  readonly members: readonly Member[]
  readonly invites: readonly Invite[]
}

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'signed-out' }
  | { status: 'ready'; access: Access }

/** Who is on a trip and which links are open, with what its owner can change about that. */
export function useSharing(tripId: string, isConnected: boolean, onSignedOut: () => void) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [newLink, setNewLink] = useState<NewLink | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (loaded.status === 'loading') void loadAccess(tripId).then(setLoaded)
    if (loaded.status === 'signed-out') onSignedOut()
  }, [loaded.status, tripId, onSignedOut])

  // A panel that stays open shows new names after a reconnect, as the rest of the trip does.
  useEffect(() => {
    if (!isConnected) return
    let isOver = false
    getMembers(tripId).then(
      (members) => !isOver && setLoaded((now) => withNamesOf(members, now)),
      (error: unknown) => console.error('The names of the members could not be loaded', error),
    )
    return () => {
      isOver = true
    }
  }, [tripId, isConnected])

  function update(change: (access: Access) => Access) {
    setLoaded((now) => (now.status === 'ready' ? { ...now, access: change(now.access) } : now))
  }

  /** Make a change on the server, and then here. */
  async function run(request: Promise<void>, change: (access: Access) => Access) {
    setError(null)
    try {
      await request
      update(change)
    } catch (cause) {
      if (!(cause instanceof ApiError)) throw cause
      if (cause.isSignedOut) onSignedOut()
      else setError(cause.message)
    }
  }

  async function invite(role: InvitedRole, lifetimeSeconds: number) {
    try {
      const { token, ...created } = await createInvite(tripId, role, lifetimeSeconds)
      setNewLink({ inviteId: created.id, url: `${location.origin}/join#${token}` })
      update((access) => ({ ...access, invites: [...access.invites, created] }))
    } catch (cause) {
      if (cause instanceof ApiError && cause.isSignedOut) onSignedOut()
      else throw cause
    }
  }

  return {
    loaded,
    newLink,
    error,
    retry: () => setLoaded({ status: 'loading' }),
    /** Throws an ApiError that the form can show. */
    invite,
    revoke: (revoked: Invite) =>
      run(revokeInvite(tripId, revoked.id), (access) => ({
        ...access,
        invites: access.invites.filter(({ id }) => id !== revoked.id),
      })),
    giveRole: (member: Member, role: InvitedRole) =>
      run(changeRole(tripId, member.id, role), (access) => ({
        ...access,
        members: access.members.map((each) => (each.id === member.id ? { ...each, role } : each)),
      })),
    /** The server revokes every link too. */
    remove: (member: Member) =>
      run(removeMember(tripId, member.id), (access) => ({
        members: access.members.filter(({ id }) => id !== member.id),
        invites: [],
      })),
  }
}

/** Takes nothing but the names, because the owner may be changing a role. */
function withNamesOf(members: readonly Member[], now: Loaded): Loaded {
  if (now.status !== 'ready') return now
  const fresh = new Map(members.map((member) => [member.id, member]))
  const renamed = now.access.members.map((member) => ({
    ...(fresh.get(member.id) ?? member),
    role: member.role,
  }))
  return { ...now, access: { ...now.access, members: renamed } }
}

async function loadAccess(tripId: string): Promise<Loaded> {
  try {
    const [members, invites] = await Promise.all([getMembers(tripId), getInvites(tripId)])
    return { status: 'ready', access: { members, invites } }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    return error.isSignedOut
      ? { status: 'signed-out' }
      : { status: 'failed', message: error.message }
  }
}
