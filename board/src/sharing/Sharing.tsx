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
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { LoadError } from '@/LoadError'
import { InviteLinks, type NewLink } from '@/sharing/InviteLinks'
import { MemberList } from '@/sharing/MemberList'

interface Props {
  tripId: string
  onSignedOut: () => void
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

/** Where the owner invites people, changes their roles and removes them. */
export function Sharing({ tripId, onSignedOut }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [newLink, setNewLink] = useState<NewLink | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (loaded.status === 'loading') void loadAccess(tripId).then(setLoaded)
    if (loaded.status === 'signed-out') onSignedOut()
  }, [loaded.status, tripId, onSignedOut])

  if (loaded.status === 'failed') {
    return <LoadError message={loaded.message} onRetry={() => setLoaded({ status: 'loading' })} />
  }
  if (loaded.status !== 'ready') return null
  const { members, invites } = loaded.access

  /** Make a change on the server, and then here. */
  async function change(request: Promise<void>, apply: (access: Access) => Access) {
    setError(null)
    try {
      await request
      setLoaded((now) => (now.status === 'ready' ? { ...now, access: apply(now.access) } : now))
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
      setLoaded((now) =>
        now.status === 'ready'
          ? { ...now, access: { ...now.access, invites: [...now.access.invites, created] } }
          : now,
      )
    } catch (cause) {
      if (cause instanceof ApiError && cause.isSignedOut) onSignedOut()
      else throw cause
    }
  }

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>
          <h3>Share this trip</h3>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {error && (
          <Alert variant="destructive">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <MemberList
          members={members}
          onChangeRole={(member, role) =>
            void change(changeRole(tripId, member.id, role), (access) => ({
              ...access,
              members: access.members.map((each) =>
                each.id === member.id ? { ...each, role } : each,
              ),
            }))
          }
          onRemove={(member) =>
            // Removing someone also revokes every link.
            void change(removeMember(tripId, member.id), (access) => ({
              members: access.members.filter(({ id }) => id !== member.id),
              invites: [],
            }))
          }
        />
        <InviteLinks
          invites={invites}
          newLink={invites.some(({ id }) => id === newLink?.inviteId) ? newLink : null}
          onCreate={invite}
          onRevoke={(revoked) =>
            void change(revokeInvite(tripId, revoked.id), (access) => ({
              ...access,
              invites: access.invites.filter(({ id }) => id !== revoked.id),
            }))
          }
        />
      </CardContent>
    </Card>
  )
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
