import { getMemberNames, type MemberName } from '@/api'
import { readNames, saveNames } from '@/offline/savedNames'

/** What to call a user of the trip. */
export type NameOf = (userId: string) => string

export interface Names {
  /** Everyone on the trip, as far as this browser knows. */
  readonly members: readonly MemberName[]
  /** Asks the server who someone is the first time that it meets them and does not know. */
  readonly nameOf: NameOf
}

/** The names of the members of one trip, also without a connection if there was one before. */
export class MemberNames {
  private readonly tripId: string
  private readonly userId: string
  /** Null until they are read or loaded. */
  private members: readonly MemberName[] | null = null
  /** Everyone who was missing from the members at some time. */
  private readonly met = new Set<string>()
  /** Those of them whom the server has not been asked about yet. */
  private unasked: ReadonlySet<string> = new Set()
  /** Those of them who were still missing when the server was asked. */
  private former: ReadonlySet<string> = new Set()
  /** Another object for each connection, so that late answers can be told apart. */
  private connection: object | null = null
  private isAsking = false
  private state: Names = this.nextState()
  private readonly listeners = new Set<() => void>()

  constructor(tripId: string, userId: string) {
    this.tripId = tripId
    this.userId = userId
  }

  readonly getState = (): Names => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Show the names saved in this browser until the server gives newer ones. */
  async readSaved(): Promise<void> {
    try {
      const saved = await readNames(this.userId, this.tripId)
      if (saved && !this.members) this.show(saved)
    } catch (error) {
      console.error('The saved names of the members cannot be read', error)
    }
  }

  /** Ask for the names now, and about anyone unknown from now on. Returns a function that stops it. */
  connect(): () => void {
    const connection = {}
    this.connection = connection
    this.isAsking = false
    void this.ask()
    return () => {
      if (this.connection === connection) this.connection = null
    }
  }

  private async ask(): Promise<void> {
    const { connection } = this
    if (!connection || this.isAsking) return
    this.isAsking = true
    do {
      // oxlint-disable-next-line eslint/no-await-in-loop -- for those who were met meanwhile
      await this.askOnce(connection)
    } while (this.connection === connection && this.unasked.size > 0)
    if (this.connection === connection) this.isAsking = false
  }

  private async askOnce(connection: object): Promise<void> {
    const asked = [...this.met, ...(this.members ?? []).map(({ id }) => id)]
    this.unasked = new Set()
    let members
    try {
      members = await getMemberNames(this.tripId)
    } catch (error) {
      // The board works without them, and they are asked for again with the next connection.
      console.error('The names of the members could not be loaded', error)
      return
    }
    if (this.connection !== connection) return
    const ids = new Set(members.map(({ id }) => id))
    this.former = new Set(asked.filter((id) => !ids.has(id)))
    for (const id of this.former) this.met.add(id)
    this.show(members)
    try {
      await saveNames(this.userId, this.tripId, members)
    } catch (error) {
      console.error('The names of the members could not be saved', error)
    }
  }

  private show(members: readonly MemberName[]): void {
    this.members = members
    this.state = this.nextState()
    for (const listener of this.listeners) listener()
  }

  private nextState(): Names {
    const names = new Map(this.members?.map(({ id, name }) => [id, name]))
    return {
      members: this.members ?? [],
      nameOf: (id) => {
        if (id === this.userId) return 'You'
        const name = names.get(id)
        if (name !== undefined) return name
        this.meet(id)
        // Whoever the server was not asked about may have joined since.
        return this.former.has(id) ? 'Former member' : 'Member'
      },
    }
  }

  private meet(id: string): void {
    if (this.met.has(id)) return
    this.met.add(id)
    this.unasked = new Set([...this.unasked, id])
    // Later, because this is called while rendering, and together for all who are met in one go.
    queueMicrotask(() => {
      if (this.unasked.size > 0) void this.ask()
    })
  }
}
