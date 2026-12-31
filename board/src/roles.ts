import type { InvitedRole } from '@/api'

export const ROLE_NAMES = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' } as const

/** Read what someone chose in a select. */
export function readInvitedRole(value: string): InvitedRole {
  if (value !== 'editor' && value !== 'viewer') throw new Error(`nobody can be given ${value}`)
  return value
}
