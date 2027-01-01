import type { Trip } from '@waypoint/core'
import { Pencil } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatDates } from '@/dates'
import { DeleteTrip } from '@/trip/DeleteTrip'
import { tripChanges } from '@/trip/tripChanges'
import { TripEditor } from '@/trip/TripEditor'
import type { TripSync } from '@/trip/TripSync'

interface Props {
  trip: Trip
  sync: TripSync
  canEdit: boolean
  /** Null if the user may not delete the trip. */
  onDelete: (() => Promise<void>) | null
}

export function TripHeader({ trip, sync, canEdit, onDelete }: Props) {
  const dates = trip.startDate && formatDates(trip.startDate, trip.days.length)
  return (
    <div className="flex min-w-0 items-start gap-1">
      <div className="min-w-0">
        <h2 className="text-lg font-medium break-words">{trip.name}</h2>
        <p className="text-sm break-words text-muted-foreground">
          {[trip.destination, dates].filter(Boolean).join(', ')}
        </p>
      </div>
      {canEdit && <EditTrip trip={trip} sync={sync} onDelete={onDelete} />}
      {/* Otherwise it is part of that dialog. */}
      {!canEdit && onDelete && (
        <DeleteTrip tripName={trip.name ?? 'this trip'} onDelete={onDelete} />
      )}
    </div>
  )
}

function EditTrip({ trip, sync, onDelete }: Omit<Props, 'canEdit'>) {
  const button = useRef<HTMLButtonElement>(null)
  const [isOpen, setIsOpen] = useState(false)
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        size="icon"
        aria-label="Edit trip"
        className="text-muted-foreground"
        onClick={() => setIsOpen(true)}
      >
        <Pencil />
      </Button>
      {isOpen && (
        <TripEditor
          trip={trip}
          onSave={tripChanges(sync).setFields}
          onDelete={onDelete}
          onClose={() => setIsOpen(false)}
          onCloseAutoFocus={() => button.current?.focus()}
        />
      )}
    </>
  )
}
