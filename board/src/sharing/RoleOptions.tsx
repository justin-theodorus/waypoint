import { NativeSelectOption } from '@/components/ui/native-select'
import { ROLE_NAMES } from '@/roles'

/** The roles an owner can give, for a select. */
export function RoleOptions() {
  return (
    <>
      <NativeSelectOption value="editor">{ROLE_NAMES.editor}</NativeSelectOption>
      <NativeSelectOption value="viewer">{ROLE_NAMES.viewer}</NativeSelectOption>
    </>
  )
}
