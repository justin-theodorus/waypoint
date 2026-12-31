import {
  type Operation,
  type OperationId,
  Replica,
  type StopField,
  type Trip,
} from '@waypoint/core'

export const DAY_COUNT = 14
/** Beyond this, stops are only changed, moved and deleted. */
export const MAX_STOPS = 300
const SEED = 31
/** How often each kind of change is made, in percent. */
export const MIX = {
  'change a detail': 45,
  'move a stop': 25,
  'vote on a stop': 13,
  'add a stop and name it': 12,
  'delete a stop': 5,
} as const

type Kind = keyof typeof MIX

const USERS = ['a1', 'b2', 'c3', 'd4'] as const
const DETAILS: readonly StopField[] = ['name', 'time', 'notes', 'link']
const YES_SHARE = 0.7
const START_MS = Date.UTC(2027, 0, 1)
const MS_BETWEEN_CHANGES = 20_000

export interface ScenarioSize {
  readonly historyCount: number
  readonly offlineCount: number
}

export interface Scenario {
  /** What is on the trip already. As many of them as in offline were made during that session. */
  readonly history: readonly Operation[]
  /** What one replica made without hearing from the others. */
  readonly offline: readonly Operation[]
  /** What the trip must say with all of them. */
  readonly merged: Trip
}

/** The same trip each time, planned by three people while a fourth is offline towards the end. */
export function makeScenario({ historyCount, offlineCount }: ScenarioSize): Scenario {
  const random = seededRandom(SEED)
  const [away, ...others] = USERS.map((user) => new Replica(`${user}00`, user))
  if (!away) throw new Error('nobody is offline')
  const group = new Group([...others, away], random)
  group.addDays()
  group.makeChanges(historyCount - offlineCount - group.made.length)

  const alone = group.continueWith([away])
  const together = group.continueWith(others)
  alone.makeChanges(offlineCount)
  together.makeChanges(offlineCount)

  const [reader] = others
  if (!reader) throw new Error('nobody is online')
  reader.receive(alone.made)
  return {
    history: [...group.made, ...together.made],
    offline: alone.made,
    merged: reader.trip(),
  }
}

/** People who hear of each other's changes at once. */
class Group {
  readonly made: Operation[] = []
  private readonly replicas: readonly Replica[]
  private readonly random: () => number
  private readonly days: OperationId[]
  /** Where each stop is that is not deleted. */
  private readonly stops: { readonly id: OperationId; day: OperationId }[]
  private nowMs: number

  constructor(replicas: readonly Replica[], random: () => number, before?: Group) {
    this.replicas = replicas
    this.random = random
    this.days = [...(before?.days ?? [])]
    this.stops = (before?.stops ?? []).map((stop) => ({ ...stop }))
    this.nowMs = before?.nowMs ?? START_MS
  }

  /** Some of them carry on without the rest. */
  continueWith(replicas: readonly Replica[]): Group {
    return new Group(replicas, this.random, this)
  }

  addDays(): void {
    for (let count = 0; count < DAY_COUNT; count++) {
      const { id } = this.make((replica, when) =>
        replica.addDay({ after: this.days.at(-1) ?? null, ...when }),
      )
      this.days.push(id)
    }
  }

  makeChanges(count: number): void {
    const end = this.made.length + count
    while (this.made.length < end) this.makeChange(end - this.made.length)
  }

  private makeChange(remaining: number): void {
    const kind = this.pickKind()
    // Naming it takes another operation.
    const canAdd = remaining > 1 && this.stops.length < MAX_STOPS
    if (this.stops.length === 0 || (kind === 'add a stop and name it' && canAdd)) {
      this.addStop(remaining)
      return
    }
    const stop = this.pick(this.stops)
    switch (kind) {
      case 'move a stop': {
        const day = this.pick(this.days)
        const after = this.pickNeighbour(day, stop.id)
        this.make((replica, when) => replica.moveStop(stop.id, { day, after, ...when }))
        stop.day = day
        break
      }
      case 'vote on a stop': {
        const isYes = this.random() < YES_SHARE
        this.make((replica, when) => replica.setVote(stop.id, isYes, when))
        break
      }
      case 'delete a stop':
        this.make((replica, when) => replica.deleteStop(stop.id, when))
        this.stops.splice(this.stops.indexOf(stop), 1)
        break
      default: {
        const field = this.pick(DETAILS)
        const value = this.writeDetail(field)
        this.make((replica, when) => replica.setStopField(stop.id, field, value, when))
      }
    }
  }

  private addStop(remaining: number): void {
    const day = this.pick(this.days)
    const after = this.pickNeighbour(day)
    const { id } = this.make((replica, when) => replica.addStop({ day, after, ...when }))
    this.stops.push({ id, day })
    if (remaining === 1) return
    const name = this.writeDetail('name')
    this.make((replica, when) => replica.setStopField(id, 'name', name, when))
  }

  private make(change: (replica: Replica, when: { nowMs: number }) => Operation): Operation {
    this.nowMs += MS_BETWEEN_CHANGES
    const operation = change(this.pick(this.replicas), { nowMs: this.nowMs })
    for (const replica of this.replicas) replica.receive([operation])
    this.made.push(operation)
    return operation
  }

  /** A stop to follow on that day, or null to be the first. */
  private pickNeighbour(day: OperationId, except?: OperationId): OperationId | null {
    const neighbours = this.stops.filter((stop) => stop.day === day && stop.id !== except)
    return neighbours.length === 0 ? null : this.pick(neighbours).id
  }

  private pickKind(): Kind {
    let left = this.random() * 100
    for (const [kind, percent] of Object.entries(MIX)) {
      left -= percent
      if (left < 0) return kind as Kind
    }
    return 'change a detail'
  }

  private writeDetail(field: StopField): string {
    const number = Math.floor(this.random() * 1_000)
    switch (field) {
      case 'name':
        return `Place number ${number}`
      case 'time':
        return `${String(number % 24).padStart(2, '0')}:${String(number % 60).padStart(2, '0')}`
      case 'link':
        return `https://example.com/places/${number}`
      case 'notes':
        return `Ask at the counter for ticket ${number}. `.repeat(1 + (number % 5))
    }
  }

  private pick<Item>(items: readonly Item[]): Item {
    const item = items[Math.floor(this.random() * items.length)]
    if (item === undefined) throw new Error('there is nothing to pick from')
    return item
  }
}

/** Numbers from 0 to 1 that are the same in every browser (mulberry32). */
function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}
