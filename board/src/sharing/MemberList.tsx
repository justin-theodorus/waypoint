import { cn } from 'cn'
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
import { readInvitedRole, ROLE_NAMES } from '@/roles'
import { RoleOptions } from '@/sharing/RoleOptions'

interface Props {
  members: readonly Member[]
  onChangeRole: (member: Member, role: InvitedRole) => void
  onRemove: (member: Member) => void
}

/** Always with the email, because several members can have the same name. */
const describe = ({ display_name, email }: Member): string =>
  display_name ? `${display_name} (${email})` : email

export function MemberList({ members, onChangeRole, onRemove }: Props) {
  return (
    <ul aria-label="Members" className="flex flex-col gap-2">
      {members.map((member) => (
        <li key={member.id} className="flex min-h-8 flex-wrap items-center gap-2 text-sm">
          <div className="min-w-40 flex-1">
            {member.display_name && <p className="break-words">{member.display_name}</p>}
            <p className={cn('break-all', member.display_name && 'text-muted-foreground')}>
              {member.email}
            </p>
          </div>
          {member.role === 'owner' ? (
            <span className="text-muted-foreground">{ROLE_NAMES.owner}</span>
          ) : (
            <div className="flex items-center gap-2">
              <NativeSelect
                aria-label={`Role of ${describe(member)}`}
                value={member.role}
                onChange={(event) => onChangeRole(member, readInvitedRole(event.target.value))}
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
        <Button variant="ghost" aria-label={`Remove ${describe(member)}`}>
          Remove
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">
            Remove{' '}
            {member.display_name && (
              <>
                <bdi>{member.display_name}</bdi> (
              </>
            )}
            {member.email}
            {member.display_name && ')'}?
          </AlertDialogTitle>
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
