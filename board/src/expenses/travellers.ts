import { idKey, type OperationId, type Traveller, type Trip } from '@waypoint/core'

/** A traveller who is on the trip, or removed from it but still part of an expense. */
export interface ShownTraveller extends Traveller {
  readonly key: string
  /** What to call them, which nobody else on the trip is called. */
  readonly label: string
  readonly isRemoved: boolean
}

export interface ShownTravellers {
  readonly all: readonly ShownTraveller[]
  readonly labelOf: (traveller: OperationId) => string
}

const NAMELESS = 'Unnamed traveller'

export const travellerName = ({ name }: Pick<Traveller, 'name'>) => name.trim() || NAMELESS

/** Everyone who can be part of an expense, as this user should see them. */
export function showTravellers(trip: Trip, userId: string): ShownTravellers {
  const taken = new Set<string>()
  const show = (traveller: Traveller, isRemoved: boolean): ShownTraveller => {
    const name = untaken(travellerName(traveller), taken)
    taken.add(name)
    const label = [name, traveller.member === userId && '(you)', isRemoved && '(removed)']
    return {
      ...traveller,
      key: idKey(traveller.id),
      label: label.filter(Boolean).join(' '),
      isRemoved,
    }
  }
  const all = [
    ...trip.travellers.map((each) => show(each, false)),
    ...trip.removedTravellers.map((each) => show(each, true)),
  ]
  const labels = new Map(all.map(({ key, label }) => [key, label]))
  return { all, labelOf: (id) => labels.get(idKey(id)) ?? NAMELESS }
}

/** The name, with a number after it if someone has it already. */
function untaken(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  let number = 2
  while (taken.has(`${name} (${number})`)) number += 1
  return `${name} (${number})`
}
