import type { Invite, InvitedRole } from '@/api'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { formatMoment } from '@/dates'
import { readInvitedRole, ROLE_NAMES } from '@/roles'
import { CopyButton } from '@/sharing/CopyButton'
import { RoleOptions } from '@/sharing/RoleOptions'
import type { NewLink } from '@/sharing/useSharing'
import { useSubmit } from '@/useSubmit'

const DAY_SECONDS = 24 * 60 * 60

interface Props {
  invites: readonly Invite[]
  /** The link that was just made, which cannot be shown again later. */
  newLink: NewLink | null
  onCreate: (role: InvitedRole, lifetimeSeconds: number) => Promise<void>
  onRevoke: (invite: Invite) => void
}

export function InviteLinks({ invites, newLink, onCreate, onRevoke }: Props) {
  const { error, isBusy, onSubmit } = useSubmit((field) =>
    onCreate(readInvitedRole(field('role')), Number(field('lifetime'))),
  )

  return (
    <div className="flex flex-col gap-4">
      <h4 className="font-medium">Invite links</h4>
      <FieldDescription id="invite-access">
        Whoever joins can read everything ever written on this trip, also what was deleted.
      </FieldDescription>
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
        <Field className="w-auto">
          <FieldLabel htmlFor="invite-role">Role</FieldLabel>
          <NativeSelect id="invite-role" name="role">
            <RoleOptions />
          </NativeSelect>
        </Field>
        <Field className="w-auto">
          <FieldLabel htmlFor="invite-lifetime">Works for</FieldLabel>
          <NativeSelect id="invite-lifetime" name="lifetime" defaultValue={7 * DAY_SECONDS}>
            <NativeSelectOption value={DAY_SECONDS}>1 day</NativeSelectOption>
            <NativeSelectOption value={7 * DAY_SECONDS}>7 days</NativeSelectOption>
            <NativeSelectOption value={30 * DAY_SECONDS}>30 days</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Button type="submit" disabled={isBusy} aria-describedby="invite-access">
          Create link
        </Button>
      </form>
      <FieldError>{error}</FieldError>
      {newLink && <NewLinkField key={newLink.inviteId} url={newLink.url} />}
      {invites.length === 0 ? (
        <p className="text-sm text-muted-foreground">There are no open links.</p>
      ) : (
        <ul aria-label="Open links" className="flex flex-col gap-2">
          {invites.map((invite) => (
            <li key={invite.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1">
                {ROLE_NAMES[invite.role]}, until {formatMoment(invite.expires_at)}
              </span>
              <Button variant="ghost" onClick={() => onRevoke(invite)}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function NewLinkField({ url }: { url: string }) {
  return (
    <Field>
      <FieldLabel htmlFor="new-link">New link</FieldLabel>
      <div className="flex gap-2">
        <Input
          id="new-link"
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <CopyButton text={url} />
      </div>
      <FieldDescription>
        Copy it now, because it is not shown again. Anyone who has it can join the trip.
      </FieldDescription>
    </Field>
  )
}
