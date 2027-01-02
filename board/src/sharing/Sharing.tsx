import { Alert, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { LoadError } from '@/LoadError'
import { InviteLinks } from '@/sharing/InviteLinks'
import { MemberList } from '@/sharing/MemberList'
import { useSharing } from '@/sharing/useSharing'

interface Props {
  tripId: string
  isConnected: boolean
  onSignedOut: () => void
}

/** Where the owner invites people, changes their roles and removes them. */
export function Sharing({ tripId, isConnected, onSignedOut }: Props) {
  const sharing = useSharing(tripId, isConnected, onSignedOut)
  const { loaded, newLink, error } = sharing

  if (loaded.status === 'failed') {
    return <LoadError message={loaded.message} onRetry={sharing.retry} />
  }
  if (loaded.status !== 'ready') return null
  const { members, invites } = loaded.access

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
          onChangeRole={(member, role) => void sharing.giveRole(member, role)}
          onRemove={(member) => void sharing.remove(member)}
        />
        <InviteLinks
          invites={invites}
          newLink={invites.some(({ id }) => id === newLink?.inviteId) ? newLink : null}
          onCreate={sharing.invite}
          onRevoke={(invite) => void sharing.revoke(invite)}
        />
      </CardContent>
    </Card>
  )
}
