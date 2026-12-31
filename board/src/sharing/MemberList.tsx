import type { InvitedRole, Member } from '@/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { ROLE_NAMES } from '@/roles'
import { RoleOptions } from '@/sharing/RoleOptions'

interface Props {
  members: readonly Member[]
  onChangeRole: (member: Member, role: InvitedRole) => void
  onRemove: (member: Member) => void
}

export function MemberList({ members, onChangeRole, onRemove }: Props) {
  return (
    <ul aria-label="Members" className="flex flex-col gap-2">
      {members.map((member) => (
        <li key={member.id} className="flex min-h-8 flex-wrap items-center gap-2 text-sm">
          <span className="min-w-40 flex-1 break-all">{member.email}</span>
          {member.role === 'owner' ? (
            <span className="text-muted-foreground">{ROLE_NAMES.owner}</span>
          ) : (
            <div className="flex items-center gap-2">
              <NativeSelect
                aria-label={`Role of ${member.email}`}
                value={member.role}
                onChange={(event) =>
                  onChangeRole(member, event.target.value === 'viewer' ? 'viewer' : 'editor')
                }
              >
                <RoleOptions />
              </NativeSelect>
              <RemoveButton member={member} onRemove={() => onRemove(member)} />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

function RemoveButton({ member, onRemove }: { member: Member; onRemove: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" aria-label={`Remove ${member.email}`}>
          Remove
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">Remove {member.email}?</AlertDialogTitle>
          <AlertDialogDescription>
            They lose access to the trip at once. All invite links stop working too, so that they
            cannot use one to come back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onRemove}>
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
