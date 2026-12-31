import { Cloud, CloudOff, RefreshCw } from 'lucide-react'
import type { ConnectionStatus } from '@/trip/TripSync'

const LABELS = { offline: 'Offline', syncing: 'Syncing', online: 'Online' } as const
const ICONS = { offline: CloudOff, syncing: RefreshCw, online: Cloud } as const

export function ConnectionIndicator({ status }: { status: ConnectionStatus }) {
  const Icon = ICONS[status]
  return (
    <output
      aria-label="Connection"
      className="flex items-center gap-1.5 text-sm text-muted-foreground"
    >
      <Icon aria-hidden className="size-4" />
      {LABELS[status]}
    </output>
  )
}
