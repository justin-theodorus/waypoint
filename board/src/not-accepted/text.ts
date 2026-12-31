import type { NotAccepted } from '@/offline/database'

export const tripNameOf = ({ tripName }: NotAccepted) => tripName ?? 'Unnamed trip'

export const countChanges = ({ length }: NotAccepted['changes']) =>
  length === 1 ? '1 change' : `${length} changes`
