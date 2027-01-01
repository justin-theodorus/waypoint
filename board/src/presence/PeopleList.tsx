import type { Trip } from '@waypoint/core'
import { cn } from 'cn'
import { CircleUserRound } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { colorOf } from '@/presence/colors'
import type { Presence, Target } from '@/presence/presence'
import { usePresence } from '@/presence/PresenceContext'
import { findStop, isSameId } from '@/trip/places'
import { stopName } from '@/trip/stopName'

interface Props {
  trip: Trip
  userId: string
}

/** Everyone who is on the trip now, and where. It stays one line high, so the board stays put. */
export function PeopleList({ trip, userId }: Props) {
  const { presence, nameOf } = usePresence()
  const others = useSyncExternalStore(presence.subscribe, presence.getOthers)
  return (
    <ul aria-label="On this trip now" className="flex gap-4 overflow-x-auto text-sm">
      <PersonItem userId={userId} name={nameOf(userId)} doing={null} />
      {others.map((person) => (
        <PersonItem
          key={person.userId}
          userId={person.userId}
          name={nameOf(person.userId)}
          doing={describe(trip, person)}
        />
      ))}
    </ul>
  )
}

function PersonItem({
  userId,
  name,
  doing,
}: {
  userId: string
  name: string
  doing: string | null
}) {
  return (
    <li className="flex shrink-0 items-center gap-1.5">
      <CircleUserRound aria-hidden className={cn('size-4', colorOf(userId).text)} />
      <span className="max-w-40 truncate">{name}</span>
      {doing && <span className="max-w-56 truncate text-muted-foreground">{doing}</span>}
    </li>
  )
}

function describe(trip: Trip, { place, dragging }: Presence): string | null {
  const moved = dragging && nameTarget(trip, dragging)
  if (moved) return `moving ${moved}`
  const on = place && nameTarget(trip, place)
  return on && `on ${on}`
}

/** Null if it is not on the trip, or not yet here. */
function nameTarget(trip: Trip, { type, id }: Target): string | null {
  if (type === 'day') {
    const index = trip.days.findIndex((day) => isSameId(day.id, id))
    return index < 0 ? null : `Day ${index + 1}`
  }
  const stop = findStop(trip, id)
  return stop ? stopName(stop) : null
}
