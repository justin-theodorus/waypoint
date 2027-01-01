import {
  isSamePresence,
  NOWHERE,
  type Person,
  type Presence,
  type Target,
  targetKey,
} from '@/presence/presence'

/** What the tabs that have the same trip open tell each other about presence. */
export type PresenceTabMessage =
  /** Where the user is in one tab, or null when that does not show the trip any more. */
  | { type: 'presence'; tabId: string; presence: Presence | null }
  /** Everyone that the tab with the connection has heard of. */
  | { type: 'people'; people: readonly Person[] }

interface Links {
  tellTabs(message: PresenceTabMessage): void
  /** Send it if this tab has the connection. */
  tellServer(presence: Presence): void
}

const NOBODY: readonly Person[] = []

/**
 * Where the user is on a trip, in whichever tab they used last, and where the others are.
 *
 * It is apart from the state of the trip, because it changes many times a second (ADR 0031).
 */
export class TripPresence {
  private readonly userId: string
  private readonly links: Links
  private readonly tabId = crypto.getRandomValues(new Uint32Array(2)).join('-')
  private own: Presence = NOWHERE
  // The one that changed last is at the end.
  private tabs: ReadonlyMap<string, Presence> = new Map()
  private people: ReadonlyMap<string, Person> = new Map()
  /** Whether the connection is a new one, over which the server tells everything again. */
  private isStale = false
  private others: readonly Person[] = NOBODY
  private byTarget: ReadonlyMap<string, readonly Person[]> = new Map()
  private readonly listeners = new Set<() => void>()

  constructor(userId: string, links: Links) {
    this.userId = userId
    this.links = links
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Everyone else on the trip, once each however many connections they have. */
  readonly getOthers = (): readonly Person[] => this.others

  /** Who else points at this day or stop, or is moving it. */
  readonly getOthersOn = (target: string): readonly Person[] => this.byTarget.get(target) ?? NOBODY

  /** This tab shows the trip from now on. */
  enter(): void {
    this.showOwn(this.own)
  }

  leave(): void {
    this.setTab(this.tabId, null)
    this.links.tellTabs({ type: 'presence', tabId: this.tabId, presence: null })
    this.forgetPeople()
  }

  show(presence: Presence): void {
    if (isSamePresence(presence, this.own)) return
    this.own = presence
    if (this.tabs.has(this.tabId)) this.showOwn(presence)
  }

  /** Tell another tab, or a new one with the connection, what this one knows. */
  tellTabs({ hasConnection }: { hasConnection: boolean }): void {
    const presence = this.tabs.get(this.tabId)
    if (presence) this.links.tellTabs({ type: 'presence', tabId: this.tabId, presence })
    if (hasConnection) this.tellPeople()
  }

  hearTab(message: PresenceTabMessage): void {
    if (message.type === 'people') {
      this.setPeople(new Map(message.people.map((person) => [person.connectionId, person])))
      return
    }
    this.setTab(message.tabId, message.presence)
    this.tellServer()
  }

  /** A tab may have crashed without a word. Those that are still there say so again. */
  forgetOtherTabs(): void {
    this.tabs = new Map([...this.tabs].filter(([tabId]) => tabId === this.tabId))
  }

  /** The server asks again from time to time, and at first it knows nothing. */
  tellServer(): void {
    const all = [...this.tabs.values()]
    const latest = all.findLast(({ place }) => place !== null) ?? all.at(-1)
    if (latest) this.links.tellServer(latest)
  }

  onConnected(): void {
    this.isStale = true
    this.tellServer()
  }

  hearServer(changed: readonly Person[], left: readonly string[]): void {
    const people = new Map(this.isStale ? [] : this.people)
    this.isStale = false
    for (const id of left) people.delete(id)
    for (const person of changed) people.set(person.connectionId, person)
    this.setPeople(people)
    this.tellPeople()
  }

  /** Without a connection nobody can say who is there. */
  forgetPeople(): void {
    if (this.people.size > 0) this.setPeople(new Map())
  }

  private showOwn(presence: Presence): void {
    this.setTab(this.tabId, presence)
    this.links.tellTabs({ type: 'presence', tabId: this.tabId, presence })
    this.tellServer()
  }

  private setTab(tabId: string, presence: Presence | null): void {
    const others = [...this.tabs].filter(([each]) => each !== tabId)
    this.tabs = new Map(presence ? [...others, [tabId, presence]] : others)
  }

  private tellPeople(): void {
    this.links.tellTabs({ type: 'people', people: [...this.people.values()] })
  }

  private setPeople(people: ReadonlyMap<string, Person>): void {
    this.people = people
    this.others = oncePerUser([...people.values()].filter(({ userId }) => userId !== this.userId))
    this.byTarget = groupByTarget(this.others, this.byTarget)
    for (const listener of this.listeners) listener()
  }
}

/** Where each of them was last, always in the same order. */
function oncePerUser(people: readonly Person[]): readonly Person[] {
  const byUser = new Map<string, Person>()
  // Someone who looks away from one device may still be on a day on another.
  const inOrder = people.toSorted(
    (a, b) => Number(a.place !== null) - Number(b.place !== null) || a.movedAtMs - b.movedAtMs,
  )
  for (const person of inOrder) byUser.set(person.userId, person)
  return [...byUser.values()].toSorted((a, b) => (a.userId < b.userId ? -1 : 1))
}

/** A list that did not change stays the same one, so that only what changed is drawn again. */
function groupByTarget(
  people: readonly Person[],
  before: ReadonlyMap<string, readonly Person[]>,
): ReadonlyMap<string, readonly Person[]> {
  const groups = new Map<string, Person[]>()
  for (const person of people) {
    for (const key of new Set(targetsOf(person).map(targetKey))) {
      groups.set(key, [...(groups.get(key) ?? []), person])
    }
  }
  return new Map(
    [...groups].map(([key, group]) => {
      const old = before.get(key)
      const isSame =
        old?.length === group.length && old.every((each, index) => each === group[index])
      return [key, isSame ? old : group]
    }),
  )
}

/** What someone is drawn on. */
const targetsOf = ({ place, pointer, dragging }: Person): Target[] =>
  [pointer && place, dragging].filter((target) => target !== null)
