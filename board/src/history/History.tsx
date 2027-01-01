import type { Trip } from '@waypoint/core'
import { useState } from 'react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { describeHistory, type HistoryEntry } from '@/history/describe'
import { HistoryItem } from '@/history/HistoryItem'
import { hasRoomFor, restore } from '@/history/restore'
import { useHistory } from '@/history/useHistory'
import { LoadError } from '@/LoadError'
import type { NameOf } from '@/trip/MemberNames'
import { SizeLimits } from '@/trip/SizeLimits'
import type { ConnectionStatus, TripSync } from '@/trip/TripSync'

interface Props {
  trip: Trip
  tripId: string
  userId: string
  sync: TripSync
  connection: ConnectionStatus
  canEdit: boolean
  nameOf: NameOf
  onSignedOut: () => void
}

/** What changed on a trip and who changed it, with a way back for those who can edit. */
export function History(props: Props) {
  const { trip, tripId, userId, sync, connection, canEdit, nameOf, onSignedOut } = props
  const isOnline = connection === 'online'
  const isOffline = connection === 'offline'
  const history = useHistory(tripId, { trip, isOnline, onSignedOut })
  const { loaded, error, isLoadingOlder } = history
  const [announcement, announce] = useState('')
  const deleted = sync.deleted()
  const entries =
    loaded && deleted
      ? describeHistory(loaded.operations, {
          trip,
          deleted,
          userId,
          nameOf,
          hasOlder: loaded.hasOlder,
        })
      : null

  async function onRestore({ name, what }: NonNullable<HistoryEntry['restorable']>) {
    const isRestored = await restore(sync, what)
    if (isRestored) announce(`Restored ${name}.`)
    return isRestored
  }

  return (
    <section aria-label="History" className="flex max-w-2xl flex-col gap-4">
      {isOffline && (
        <Alert>
          <AlertTitle>
            {entries
              ? 'History needs a connection. You see what was loaded before.'
              : 'History needs a connection. It loads when you are back online.'}
          </AlertTitle>
        </Alert>
      )}
      {error && !isOffline && <LoadError message={error} onRetry={() => void history.refresh()} />}
      {canEdit && <SizeLimits trip={trip} />}
      {!entries && !error && !isOffline && (
        <p className="text-muted-foreground">Loading history.</p>
      )}
      {entries && (
        <ol className="divide-y rounded-lg border">
          {entries.map((entry) => {
            const { restorable } = entry
            return (
              <HistoryItem
                key={entry.key}
                entry={entry}
                nameOf={nameOf}
                hasRoom={!restorable || hasRoomFor(trip, restorable.what)}
                onRestore={canEdit && restorable ? () => onRestore(restorable) : null}
              />
            )
          })}
        </ol>
      )}
      {loaded?.hasOlder && (
        <Button
          variant="outline"
          className="self-start"
          disabled={isOffline || isLoadingOlder}
          onClick={() => void history.loadOlder()}
        >
          Load older changes
        </Button>
      )}
      <output aria-label="Restored" className="sr-only">
        {announcement}
      </output>
    </section>
  )
}
