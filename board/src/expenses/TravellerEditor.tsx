import type { Traveller } from '@waypoint/core'
import type { SyntheticEvent } from 'react'
import type { Role, User } from '@/api'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import type { TravellerChange } from '@/expenses/expenseChanges'
import { GoneNotice } from '@/expenses/GoneNotice'
import { useLinkableMembers } from '@/expenses/useLinkableMembers'
import { MAX_TITLE_LENGTH } from '@/limits'
import { EditorDialog } from '@/trip/EditorDialog'
import { useDraft } from '@/trip/useDraft'

interface Props {
  traveller: Traveller
  tripId: string
  user: User
  role: Role
  /** Whether someone removed the traveller since they were opened. */
  isRemoved: boolean
  /** Whether the trip has room for the traveller to come back. */
  canRestore: boolean
  /** Each returns whether it was saved. The editor stays open if not, to keep what was typed. */
  onSave: (change: TravellerChange) => Promise<boolean>
  onRemove: () => Promise<boolean>
  onRestore: () => Promise<boolean>
  onClose: () => void
  /** Called when the editor gives the focus back. */
  onCloseAutoFocus: (event: Event) => void
}

/** Renames a traveller, links them to a member or removes them. */
export function TravellerEditor(props: Props) {
  const { traveller, tripId, user, role, isRemoved, onRemove, onRestore, onClose } = props
  const { id, typed, field, run, hasFailed, hasTyped } = useDraft<'name' | 'member'>(traveller)
  const { members, isEveryone, hasFailed: isIncomplete } = useLinkableMembers(tripId, user, role)

  async function save() {
    const name = typed.name?.trim()
    const member = typed.member === '' ? null : typed.member
    const isSaved = await props.onSave({
      ...(name !== undefined && name !== traveller.name && { name }),
      ...(member !== undefined && member !== traveller.member && { member }),
    })
    if (isSaved) onClose()
    return isSaved
  }

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    void run(save)
  }

  const linked = field('member').value
  const isLinkedShown = linked === '' || members.some((member) => member.id === linked)
  return (
    <EditorDialog
      title="Edit traveller"
      description="Rename this traveller, link them to a member or remove them."
      hasTyped={hasTyped}
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={props.onCloseAutoFocus}
    >
      {isRemoved && (
        <GoneNotice
          text="Someone removed this traveller."
          canRestore={props.canRestore}
          onRestore={() => void run(onRestore)}
        />
      )}
      <form onSubmit={onSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
            <Input
              {...field('name')}
              required
              pattern=".*\S.*"
              title="Not only spaces"
              maxLength={MAX_TITLE_LENGTH}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-member`}>Member</FieldLabel>
            <NativeSelect {...field('member')} aria-describedby={`${id}-member-help`}>
              <NativeSelectOption value="">Not a member</NativeSelectOption>
              {members.map((member) => (
                <NativeSelectOption key={member.id} value={member.id}>
                  {member.id === user.id ? `You, ${member.email}` : member.email}
                </NativeSelectOption>
              ))}
              {!isLinkedShown && (
                <NativeSelectOption value={linked}>
                  {isEveryone ? 'Someone who left the trip' : 'Another member'}
                </NativeSelectOption>
              )}
            </NativeSelect>
            <FieldDescription id={`${id}-member-help`}>
              {isIncomplete
                ? 'The other members cannot be listed right now. Try again when you are online.'
                : 'Their balance is then marked as theirs.'}
            </FieldDescription>
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={isRemoved}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="ml-auto"
              disabled={isRemoved}
              onClick={() => void run(onRemove)}
            >
              Remove traveller
            </Button>
          </div>
        </FieldGroup>
      </form>
    </EditorDialog>
  )
}
