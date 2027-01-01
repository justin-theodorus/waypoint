import type { Stop } from '@waypoint/core'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { EditorDialog } from '@/trip/EditorDialog'
import { StopFacts } from '@/trip/StopCard'
import { stopName } from '@/trip/stopName'

interface Props {
  stop: Stop
  /** The day it is on, or Ideas. Null once someone has deleted the stop. */
  where: string | null
  votes: ReactNode
  /** Without these, the location cannot be changed. */
  locationActions: {
    /** Null without a map. */
    readonly onMove: (() => void) | null
    /** Returns whether it was saved. */
    readonly onRemove: () => Promise<boolean>
  } | null
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}

/** All of a stop that was opened on the map. */
export function OpenedStop({
  stop,
  where,
  votes,
  locationActions,
  onClose,
  onCloseAutoFocus,
}: Props) {
  const [hasFailed, setHasFailed] = useState(false)
  const isDeleted = where === null
  return (
    <EditorDialog
      title={stopName(stop)}
      description="The details of this stop."
      hasTyped={false}
      hasFailed={hasFailed}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {isDeleted && (
        <Alert>
          <AlertTitle>Someone deleted this stop.</AlertTitle>
        </Alert>
      )}
      <div className="flex flex-col items-start gap-1 text-sm">
        {where && <p className="text-muted-foreground">{where}</p>}
        <StopFacts stop={stop} />
        {votes}
      </div>
      {locationActions && stop.location && (
        <div className="flex gap-2">
          <Button
            disabled={isDeleted || !locationActions.onMove}
            onClick={() => locationActions.onMove?.()}
          >
            Move pin
          </Button>
          <Button
            variant="outline"
            disabled={isDeleted}
            onClick={() =>
              void locationActions.onRemove().then((isSaved) => setHasFailed(!isSaved))
            }
          >
            Remove location
          </Button>
        </div>
      )}
    </EditorDialog>
  )
}
