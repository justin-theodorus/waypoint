import { type Balance, balances } from './balances.ts'
import { dateAfter } from './dates.ts'
import { FugueList } from './fugue.ts'
import { isHexId } from './ids.ts'
import {
  type Change,
  compareIds,
  compareTimestamps,
  FORMAT_VERSION,
  idKey,
  isTooFarAhead,
  type Location,
  nextTimestamp,
  type Operation,
  type OperationId,
  type Place,
  references,
  type Revision,
  type Snapshot,
  type StopField,
  type Timestamp,
  travellersIn,
  type TripField,
} from './operations.ts'
import { comparePrecedence, Registers } from './registers.ts'
import { operationFromJson, operationToJson } from './serialization.ts'

/**
 * A stop that is on the trip. A detail is null until someone sets it, and once cleared.
 *
 * Votes are the IDs of the users who voted that way, in order. A user is in at most one of them.
 */
export interface Stop {
  readonly id: OperationId
  readonly name: string | null
  readonly time: string | null
  readonly notes: string | null
  readonly link: string | null
  readonly location: Location | null
  readonly yesVotes: readonly string[]
  readonly noVotes: readonly string[]
}

/**
 * A day with its stops in order.
 *
 * Its date is null until the trip has a start date, and past the last one a calendar can write. A
 * deleted day has none either.
 */
export interface Day {
  readonly id: OperationId
  readonly date: string | null
  readonly stops: readonly Stop[]
}

/** A traveller, and the ID of the user they are linked to as a member, if any. */
export interface Traveller {
  readonly id: OperationId
  readonly name: string
  readonly member: string | null
}

/** An expense that is on the trip, with the only revision that counts. */
export interface Expense {
  readonly id: OperationId
  readonly revision: Revision
}

/**
 * What a trip says now, with its days in order. A field is null until someone sets it.
 *
 * Ideas end with the stops of deleted days, in the order those days had before any moves.
 *
 * Travellers and expenses are in the order they were added. Removed travellers are only those who
 * are still part of an expense, and so of the balances.
 */
export interface Trip {
  readonly name: string | null
  readonly startDate: string | null
  readonly destination: string | null
  readonly days: readonly Day[]
  readonly ideas: readonly Stop[]
  readonly travellers: readonly Traveller[]
  readonly removedTravellers: readonly Traveller[]
  readonly expenses: readonly Expense[]
  readonly balances: readonly Balance[]
}

/**
 * What is not on the trip now, each with what restoring it would bring back.
 *
 * The stops of deleted days are in Ideas meanwhile. Days are in the order of the trip, stops by ID,
 * and travellers and expenses in the order they were added.
 */
export interface Deleted {
  readonly days: readonly Day[]
  readonly stops: readonly Stop[]
  readonly travellers: readonly Traveller[]
  readonly expenses: readonly Expense[]
}

/** When a change is made: the wall clock in milliseconds since the Unix epoch. */
export interface ChangeTime {
  readonly nowMs: number
}

/** The server's time, and how far the clock that operations were made with is ahead of it. */
export interface ServerClock {
  readonly serverMs: number
  readonly leadMs: number
}

/** Where a day goes: directly after another one, or first if after is null. */
export interface DayPlacement extends ChangeTime {
  readonly after: OperationId | null
}

/**
 * Where a stop goes: in a day, or in Ideas if day is null.
 *
 * It goes directly after another stop shown there, or first if after is null.
 */
export interface StopPlacement extends ChangeTime {
  readonly day: OperationId | null
  readonly after: OperationId | null
}

/** The day that a stop was put in, or null for Ideas, and its place in the order. */
interface StopPosition {
  readonly stop: OperationId
  readonly day: OperationId | null
  readonly place: OperationId
  /** The list that the place is in. */
  readonly places: FugueList
}

interface Vote {
  readonly user: string
  readonly value: boolean | null
}

/** A traveller or an expense, also a deleted one. */
interface Added {
  readonly id: OperationId
  readonly timestamp: Timestamp
}

const EMPTY_SNAPSHOT: Snapshot = {
  versionVector: {},
  latestTimestamp: { wallMs: 0, counter: 0 },
  operations: [],
}

/**
 * One replica's copy of one trip.
 *
 * Sequence numbers and version vectors belong to the trip, so a replica that holds several trips
 * counts from 1 in each. To reopen a saved replica, start from its snapshot, if it has one, and
 * receive its saved operations before making a change. Otherwise the change would reuse a sequence
 * number.
 */
export class Replica {
  private readonly replicaId: string
  private readonly author: string
  private readonly startedFrom: Snapshot
  private latest: Timestamp
  private readonly vector: Map<string, number>
  // Those after the snapshot, in the order they were applied, so nothing comes before an operation
  // it depends on.
  private readonly applied: Operation[] = []
  // Held operations, under the first missing operation that each one waits for.
  private readonly held = new Map<string, Map<string, Operation>>()
  private readonly fields = new Registers<TripField, string>()
  private readonly dayPlaces = new FugueList()
  // Which place each day is in. The other places in the list are empty.
  private readonly dayPositions = new Registers<string, { day: OperationId; place: OperationId }>()
  private readonly dayDeletions = new Registers<string, boolean>()
  // The stop places of each day and of Ideas, by listKey.
  private readonly stopPlaces = new Map<string, FugueList>()
  // Which of those lists each stop place is in.
  private readonly listOfPlace = new Map<string, FugueList>()
  private readonly stopPositions = new Registers<string, StopPosition>()
  private readonly stopDeletions = new Registers<string, boolean>()
  // One register for each field of each stop.
  private readonly stopFields = new Registers<`${string} ${StopField}`, string | null>()
  private readonly stopLocations = new Registers<string, Location | null>()
  // The vote of each user on each stop.
  private readonly votes = new Map<string, Registers<string, Vote>>()
  private readonly travellers = new Map<string, Added>()
  private readonly travellerNames = new Registers<string, string>()
  private readonly travellerMembers = new Registers<string, string | null>()
  private readonly travellerDeletions = new Registers<string, boolean>()
  private readonly expenses = new Map<string, Added>()
  private readonly revisions = new Registers<string, Revision>()
  private readonly expenseDeletions = new Registers<string, boolean>()

  /** A snapshot is not checked again: snapshotFromJson does that. */
  constructor(replicaId: string, author: string, snapshot: Snapshot = EMPTY_SNAPSHOT) {
    if (!isHexId(replicaId) || !isHexId(author)) {
      throw new Error('replicaId and author must be lowercase hexadecimal')
    }
    this.replicaId = replicaId
    this.author = author
    this.startedFrom = snapshot
    this.latest = snapshot.latestTimestamp
    this.vector = new Map(Object.entries(snapshot.versionVector))
    for (const operation of snapshot.operations) this.merge(operation)
  }

  /** One snapshot of the same trip that covers everything that either of them covers. */
  static combineSnapshots(first: Snapshot, second: Snapshot): Snapshot {
    const combined = new Replica('0', '0', first)
    // What the first one covers and does not hold no longer matters.
    const added = second.operations.filter(({ id }) => !combined.has(id))
    for (const operation of added) {
      combined.merge(operation)
      combined.applied.push(operation)
    }
    const { latestTimestamp } = second
    if (compareTimestamps(latestTimestamp, combined.latest) > 0) combined.latest = latestTimestamp
    for (const [replicaId, seq] of Object.entries(second.versionVector)) {
      combined.vector.set(replicaId, Math.max(seq, combined.lastSeq(replicaId)))
    }
    return combined.snapshot()
  }

  /** Change a field here and return the operation to send to the other replicas. */
  setTripField(field: TripField, value: string, { nowMs }: ChangeTime): Operation {
    return this.change({ type: 'set_trip_field', field, value }, nowMs)
  }

  /** Add a day. The ID of the returned operation is the ID of the day. */
  addDay({ after, nowMs }: DayPlacement): Operation {
    return this.change({ type: 'add_day', place: this.dayPlaceAfter(after) }, nowMs)
  }

  moveDay(day: OperationId, { after, nowMs }: DayPlacement): Operation {
    this.requireDay(day)
    return this.change({ type: 'move_day', day, place: this.dayPlaceAfter(after) }, nowMs)
  }

  deleteDay(day: OperationId, { nowMs }: ChangeTime): Operation {
    this.requireDay(day)
    return this.change({ type: 'delete_day', day }, nowMs)
  }

  /** Bring back a deleted day, to where the winning move put it. */
  restoreDay(day: OperationId, { nowMs }: ChangeTime): Operation {
    if (!this.dayDeletions.get(idKey(day))) throw new Error('the day is not deleted')
    return this.change({ type: 'restore_day', day }, nowMs)
  }

  /** Add a stop. The ID of the returned operation is the ID of the stop. */
  addStop({ day, after, nowMs }: StopPlacement): Operation {
    return this.change({ type: 'add_stop', day, place: this.stopPlaceAfter(day, after) }, nowMs)
  }

  moveStop(stop: OperationId, { day, after, nowMs }: StopPlacement): Operation {
    this.requireStop(stop)
    const place = this.stopPlaceAfter(day, after)
    return this.change({ type: 'move_stop', stop, day, place }, nowMs)
  }

  /** Change a field of a stop, or clear it with null. */
  setStopField(
    stop: OperationId,
    field: StopField,
    value: string | null,
    { nowMs }: ChangeTime,
  ): Operation {
    this.requireStop(stop)
    return this.change({ type: 'set_stop_field', stop, field, value }, nowMs)
  }

  /** Change the location of a stop, or clear it with null. */
  setStopLocation(stop: OperationId, location: Location | null, { nowMs }: ChangeTime): Operation {
    this.requireStop(stop)
    return this.change({ type: 'set_stop_location', stop, location }, nowMs)
  }

  /** Vote yes (true) or no (false) as this replica's user, or take the vote back (null). */
  setVote(stop: OperationId, value: boolean | null, { nowMs }: ChangeTime): Operation {
    this.requireStop(stop)
    return this.change({ type: 'set_vote', stop, value }, nowMs)
  }

  deleteStop(stop: OperationId, { nowMs }: ChangeTime): Operation {
    this.requireStop(stop)
    return this.change({ type: 'delete_stop', stop }, nowMs)
  }

  /** Bring back a deleted stop, with the changes and moves made to it meanwhile. */
  restoreStop(stop: OperationId, { nowMs }: ChangeTime): Operation {
    if (!this.stopDeletions.get(idKey(stop))) throw new Error('the stop is not deleted')
    return this.change({ type: 'restore_stop', stop }, nowMs)
  }

  /** Add a traveller. The ID of the returned operation is the ID of the traveller. */
  addTraveller(name: string, { nowMs }: ChangeTime): Operation {
    return this.change({ type: 'add_traveller', name }, nowMs)
  }

  setTravellerName(traveller: OperationId, name: string, { nowMs }: ChangeTime): Operation {
    this.requireTraveller(traveller)
    return this.change({ type: 'set_traveller_name', traveller, name }, nowMs)
  }

  /** Link a traveller to a member, by the ID of that user, or to nobody with null. */
  setTravellerMember(
    traveller: OperationId,
    member: string | null,
    { nowMs }: ChangeTime,
  ): Operation {
    this.requireTraveller(traveller)
    return this.change({ type: 'set_traveller_member', traveller, member }, nowMs)
  }

  /** Take a traveller off the trip. Their expenses stay and still count. */
  deleteTraveller(traveller: OperationId, { nowMs }: ChangeTime): Operation {
    this.requireTraveller(traveller)
    return this.change({ type: 'delete_traveller', traveller }, nowMs)
  }

  /** Bring back a deleted traveller, with the changes made to them meanwhile. */
  restoreTraveller(traveller: OperationId, { nowMs }: ChangeTime): Operation {
    if (!this.travellerDeletions.get(idKey(traveller))) {
      throw new Error('the traveller is not deleted')
    }
    return this.change({ type: 'restore_traveller', traveller }, nowMs)
  }

  /**
   * Add an expense. The ID of the returned operation is the ID of the expense.
   *
   * A repayment is an expense paid by one traveller entirely for another. Deleted travellers can be
   * part of an expense, so that they can settle what they owe.
   */
  addExpense(revision: Revision, { nowMs }: ChangeTime): Operation {
    this.requireKnownTravellers(revision)
    return this.change({ type: 'add_expense', revision }, nowMs)
  }

  /** Replace everything that an expense says. */
  correctExpense(expense: OperationId, revision: Revision, { nowMs }: ChangeTime): Operation {
    this.requireExpense(expense)
    this.requireKnownTravellers(revision)
    return this.change({ type: 'correct_expense', expense, revision }, nowMs)
  }

  deleteExpense(expense: OperationId, { nowMs }: ChangeTime): Operation {
    this.requireExpense(expense)
    return this.change({ type: 'delete_expense', expense }, nowMs)
  }

  /** Bring back a deleted expense, with the latest revision added to it meanwhile. */
  restoreExpense(expense: OperationId, { nowMs }: ChangeTime): Operation {
    if (!this.expenseDeletions.get(idKey(expense))) throw new Error('the expense is not deleted')
    return this.change({ type: 'restore_expense', expense }, nowMs)
  }

  /**
   * Take in operations from elsewhere, in any order and any number of times.
   *
   * An operation is held, and does not show, until the earlier ones of its replica and the ones it
   * refers to are here. It is not checked again: operationFromJson does that.
   */
  receive(operations: Iterable<Operation>): void {
    for (const operation of operations) {
      const arrived = [operation]
      let candidate
      while ((candidate = arrived.pop())) {
        if (this.has(candidate.id)) continue
        const missing = this.firstMissing(candidate)
        if (missing) {
          this.hold(candidate, missing)
          continue
        }
        this.apply(candidate)
        for (const released of this.release(candidate.id)) arrived.push(released)
      }
    }
  }

  /**
   * Take in pending operations, after correcting those that a wrong clock put in the future.
   *
   * An operation too far ahead of the server gets the time at which it was really made, but always
   * comes after everything else here. Returns all of them in their original order, as they are now.
   *
   * No other replica may have them (ADR 0023), and neither may this one.
   */
  restamp(operations: Iterable<Operation>, { serverMs, leadMs }: ServerClock): Operation[] {
    const restamped: Operation[] = []
    // Not this.latest, which leaves out what is held.
    let { latest } = this
    for (const operation of [...operations].toSorted(comparePrecedence)) {
      if (this.has(operation.id)) throw new Error('the operation already has its timestamp here')
      const madeMs = Math.min(operation.timestamp.wallMs - leadMs, serverMs)
      const timestamp = isTooFarAhead(operation, serverMs)
        ? nextTimestamp(latest, madeMs)
        : operation.timestamp
      if (compareTimestamps(timestamp, latest) > 0) latest = timestamp
      restamped.push({ ...operation, timestamp })
    }
    this.receive(restamped)
    return restamped
  }

  trip(): Trip {
    const startDate = this.fields.get('start_date') ?? null
    const stops = this.stopsBy((position) => this.shownIn(position))
    const expenses = this.readExpenses({ deleted: false })
    const revisions = expenses.map(({ revision }) => revision)
    const involved = new Set(revisions.flatMap(travellersIn).map(idKey))
    const travellers = this.readTravellers()
    const isDeleted = ({ id }: Traveller) => this.isDeletedTraveller(id)
    return {
      name: this.fields.get('name') ?? null,
      startDate,
      destination: this.fields.get('destination') ?? null,
      days: this.readDays({ deleted: false }).map((id, index) => ({
        id,
        date: startDate === null ? null : dateAfter(startDate, index),
        stops: stops.get(listKey(id)) ?? [],
      })),
      ideas: stops.get(listKey(null)) ?? [],
      travellers: travellers.filter((each) => !isDeleted(each)),
      removedTravellers: travellers.filter(
        (each) => isDeleted(each) && involved.has(idKey(each.id)),
      ),
      expenses,
      balances: balances(revisions),
    }
  }

  deleted(): Deleted {
    const stops = this.stopsBy(({ day }) => day)
    return {
      days: this.readDays({ deleted: true }).map((id) => ({
        id,
        date: null,
        stops: stops.get(listKey(id)) ?? [],
      })),
      stops: this.stopPositions
        .values()
        .map(({ stop }) => stop)
        .filter((stop) => this.stopDeletions.get(idKey(stop)))
        .toSorted(compareIds)
        .map((stop) => this.readStop(stop)),
      travellers: this.readTravellers().filter(({ id }) => this.isDeletedTraveller(id)),
      expenses: this.readExpenses({ deleted: true }),
    }
  }

  /** The last sequence number applied from each replica. Held operations do not count. */
  versionVector(): Record<string, number> {
    return Object.fromEntries(this.vector)
  }

  /**
   * The operations applied here that a replica with this version vector does not have.
   *
   * Throws if it lacks some that the snapshot this replica started from covers. They cannot be
   * listed here, so it needs a snapshot instead.
   */
  missingFrom(versionVector: Readonly<Record<string, number>>): Operation[] {
    const covered = Object.entries(this.startedFrom.versionVector)
    if (covered.some(([replicaId, seq]) => seq > (versionVector[replicaId] ?? 0))) {
      throw new Error('operations from before the snapshot are missing')
    }
    return this.applied.filter(({ id }) => id.seq > (versionVector[id.replicaId] ?? 0))
  }

  /** The trip as it is here, for a replica to start from. Held operations are left out. */
  snapshot(): Snapshot {
    const registers = [
      this.fields,
      this.dayDeletions,
      this.stopDeletions,
      this.stopFields,
      this.stopLocations,
      ...this.votes.values(),
      this.travellerNames,
      this.travellerMembers,
      this.travellerDeletions,
      this.revisions,
      this.expenseDeletions,
    ]
    const winners = registers.flatMap((each) => each.winnerIds())
    const needed = new Set([
      ...[...this.dayPlaces, ...winners].map(idKey),
      ...this.listOfPlace.keys(),
      ...this.travellers.keys(),
      ...this.expenses.keys(),
    ])
    return {
      versionVector: this.versionVector(),
      latestTimestamp: this.latest,
      operations: [...this.startedFrom.operations, ...this.applied].filter(({ id }) =>
        needed.has(idKey(id)),
      ),
    }
  }

  private change(change: Change, nowMs: number): Operation {
    const made: Operation = {
      id: { replicaId: this.replicaId, seq: this.lastSeq(this.replicaId) + 1 },
      timestamp: nextTimestamp(this.latest, nowMs),
      author: this.author,
      change,
      formatVersion: FORMAT_VERSION,
    }
    // A change made here must pass the same checks as one from elsewhere.
    const operation = operationFromJson(operationToJson(made))
    this.receive([operation])
    return operation
  }

  private lastSeq(replicaId: string): number {
    return this.vector.get(replicaId) ?? 0
  }

  private has(id: OperationId): boolean {
    return id.seq <= this.lastSeq(id.replicaId)
  }

  /** The first operation not applied here that this one has to wait for. */
  private firstMissing({ id, change }: Operation): OperationId | undefined {
    const previous = id.seq === 1 ? [] : [{ replicaId: id.replicaId, seq: id.seq - 1 }]
    return [...previous, ...references(change)].find((each) => !this.has(each))
  }

  private hold(operation: Operation, missing: OperationId): void {
    const waiting = this.held.get(idKey(missing)) ?? new Map<string, Operation>()
    if (!waiting.has(idKey(operation.id))) waiting.set(idKey(operation.id), operation)
    this.held.set(idKey(missing), waiting)
  }

  private release(arrived: OperationId): Iterable<Operation> {
    const waiting = this.held.get(idKey(arrived))
    this.held.delete(idKey(arrived))
    return waiting?.values() ?? []
  }

  private apply(operation: Operation): void {
    this.vector.set(operation.id.replicaId, operation.id.seq)
    this.applied.push(operation)
    this.merge(operation)
  }

  private merge(operation: Operation): void {
    const { id, timestamp, author, change } = operation
    if (compareTimestamps(timestamp, this.latest) > 0) this.latest = timestamp
    switch (change.type) {
      case 'set_trip_field':
        this.fields.write(change.field, change.value, operation)
        break
      case 'add_day':
        this.putDay(id, change.place, operation)
        break
      case 'move_day':
        if (this.dayPositions.get(idKey(change.day))) {
          this.putDay(change.day, change.place, operation)
        }
        break
      case 'delete_day':
        this.dayDeletions.write(idKey(change.day), true, operation)
        break
      case 'restore_day':
        this.dayDeletions.write(idKey(change.day), false, operation)
        break
      case 'add_stop':
        this.putStop(id, change.day, change.place, operation)
        break
      case 'move_stop':
        if (this.stopPositions.get(idKey(change.stop))) {
          this.putStop(change.stop, change.day, change.place, operation)
        }
        break
      case 'set_stop_field':
        this.stopFields.write(`${idKey(change.stop)} ${change.field}`, change.value, operation)
        break
      case 'set_stop_location':
        this.stopLocations.write(idKey(change.stop), change.location, operation)
        break
      case 'set_vote':
        this.votesOn(change.stop).write(author, { user: author, value: change.value }, operation)
        break
      case 'delete_stop':
        this.stopDeletions.write(idKey(change.stop), true, operation)
        break
      case 'restore_stop':
        this.stopDeletions.write(idKey(change.stop), false, operation)
        break
      case 'add_traveller':
        this.travellers.set(idKey(id), operation)
        this.travellerNames.write(idKey(id), change.name, operation)
        break
      case 'set_traveller_name':
        this.travellerNames.write(idKey(change.traveller), change.name, operation)
        break
      case 'set_traveller_member':
        this.travellerMembers.write(idKey(change.traveller), change.member, operation)
        break
      case 'delete_traveller':
        this.travellerDeletions.write(idKey(change.traveller), true, operation)
        break
      case 'restore_traveller':
        this.travellerDeletions.write(idKey(change.traveller), false, operation)
        break
      case 'add_expense':
        if (this.knowsTravellers(change.revision)) {
          this.expenses.set(idKey(id), operation)
          this.revisions.write(idKey(id), change.revision, operation)
        }
        break
      case 'correct_expense':
        if (this.expenses.has(idKey(change.expense)) && this.knowsTravellers(change.revision)) {
          this.revisions.write(idKey(change.expense), change.revision, operation)
        }
        break
      case 'delete_expense':
        this.expenseDeletions.write(idKey(change.expense), true, operation)
        break
      case 'restore_expense':
        this.expenseDeletions.write(idKey(change.expense), false, operation)
        break
      default:
        change satisfies never
    }
  }

  private putDay(day: OperationId, place: Place, operation: Operation): void {
    // Throwing here would block the replica that made it, so it has no effect instead.
    if (!this.dayPlaces.add(operation.id, place)) return
    this.dayPositions.write(idKey(day), { day, place: operation.id }, operation)
  }

  private putStop(
    stop: OperationId,
    day: OperationId | null,
    place: Place,
    operation: Operation,
  ): void {
    if (day && !this.dayPositions.get(idKey(day))) return
    const ownPlaces = this.stopPlacesOf(day)
    const places = place.parent ? this.listOfPlace.get(idKey(place.parent)) : ownPlaces
    // Only a stop in Ideas can be in another list, because it may follow one of a deleted day.
    if (!places || (day && places !== ownPlaces)) return
    places.add(operation.id, place)
    this.listOfPlace.set(idKey(operation.id), places)
    this.stopPositions.write(idKey(stop), { stop, day, place: operation.id, places }, operation)
  }

  private stopPlacesOf(day: OperationId | null): FugueList {
    const places = this.stopPlaces.get(listKey(day)) ?? new FugueList()
    this.stopPlaces.set(listKey(day), places)
    return places
  }

  private votesOn(stop: OperationId): Registers<string, Vote> {
    const votes = this.votes.get(idKey(stop)) ?? new Registers<string, Vote>()
    this.votes.set(idKey(stop), votes)
    return votes
  }

  private readDays({ deleted }: { deleted: boolean }): OperationId[] {
    const dayIn = new Map(
      this.dayPositions
        .values()
        .filter(({ day }) => (this.dayDeletions.get(idKey(day)) ?? false) === deleted)
        .map(({ day, place }) => [idKey(place), day]),
    )
    return [...this.dayPlaces].flatMap((place) => dayIn.get(idKey(place)) ?? [])
  }

  /** The stops that are not deleted, in order, by the listKey of the day this gives for each. */
  private stopsBy(dayOf: (position: StopPosition) => OperationId | null): Map<string, Stop[]> {
    const positionIn = new Map(
      this.stopPositions
        .values()
        .filter(({ stop }) => !this.stopDeletions.get(idKey(stop)))
        .map((position) => [idKey(position.place), position]),
    )
    const found = new Map<string, Stop[]>()
    // By the first place of each day, which has its ID, so that moving a day leaves Ideas alone.
    for (const day of [null, ...this.dayPlaces]) {
      for (const place of this.stopPlaces.get(listKey(day)) ?? []) {
        const position = positionIn.get(idKey(place))
        if (!position) continue
        const key = listKey(dayOf(position))
        const stops = found.get(key) ?? []
        stops.push(this.readStop(position.stop))
        found.set(key, stops)
      }
    }
    return found
  }

  /** The day that shows a stop with this position, or null for Ideas. */
  private shownIn({ day }: StopPosition): OperationId | null {
    return day && !this.dayDeletions.get(idKey(day)) ? day : null
  }

  private readStop(id: OperationId): Stop {
    const key = idKey(id)
    const votes = this.votes.get(key)?.values() ?? []
    const usersWith = (wanted: boolean) =>
      votes
        .filter(({ value }) => value === wanted)
        .map(({ user }) => user)
        .toSorted()
    return {
      id,
      name: this.stopFields.get(`${key} name`) ?? null,
      time: this.stopFields.get(`${key} time`) ?? null,
      notes: this.stopFields.get(`${key} notes`) ?? null,
      link: this.stopFields.get(`${key} link`) ?? null,
      location: this.stopLocations.get(key) ?? null,
      yesVotes: usersWith(true),
      noVotes: usersWith(false),
    }
  }

  /** Throw unless the day is on the trip, and return its place. */
  private requireDay(day: OperationId): OperationId {
    const position = this.dayPositions.get(idKey(day))
    if (!position || this.dayDeletions.get(idKey(day))) {
      throw new Error('the day is not on the trip')
    }
    return position.place
  }

  private dayPlaceAfter(day: OperationId | null): Place {
    return this.dayPlaces.placeAfter(day && this.requireDay(day))
  }

  private requireStop(stop: OperationId): StopPosition {
    const position = this.stopPositions.get(idKey(stop))
    if (!position || this.stopDeletions.get(idKey(stop))) {
      throw new Error('the stop is not on the trip')
    }
    return position
  }

  private stopPlaceAfter(day: OperationId | null, stop: OperationId | null): Place {
    if (day) this.requireDay(day)
    if (!stop) return this.stopPlacesOf(day).placeAfter(null)
    const position = this.requireStop(stop)
    if (listKey(this.shownIn(position)) !== listKey(day)) {
      throw new Error('the stop to follow is somewhere else')
    }
    return position.places.placeAfter(position.place)
  }

  private knowsTravellers(revision: Revision): boolean {
    return travellersIn(revision).every((each) => this.travellers.has(idKey(each)))
  }

  /** Everyone who was ever added, also those that are deleted. */
  private readTravellers(): Traveller[] {
    return inOrderAdded(this.travellers).flatMap((id) => {
      const name = this.travellerNames.get(idKey(id))
      if (name === undefined) return []
      return { id, name, member: this.travellerMembers.get(idKey(id)) ?? null }
    })
  }

  private isDeletedTraveller(traveller: OperationId): boolean {
    return this.travellerDeletions.get(idKey(traveller)) === true
  }

  private readExpenses({ deleted }: { deleted: boolean }): Expense[] {
    return inOrderAdded(this.expenses).flatMap((id) => {
      const revision = this.revisions.get(idKey(id))
      const isDeleted = this.expenseDeletions.get(idKey(id)) ?? false
      if (!revision || isDeleted !== deleted) return []
      return { id, revision }
    })
  }

  private requireTraveller(traveller: OperationId): void {
    const key = idKey(traveller)
    if (!this.travellers.has(key) || this.travellerDeletions.get(key)) {
      throw new Error('the traveller is not on the trip')
    }
  }

  private requireKnownTravellers(revision: Revision): void {
    if (!this.knowsTravellers(revision)) {
      throw new Error('someone in the expense is not a traveller')
    }
  }

  private requireExpense(expense: OperationId): void {
    const key = idKey(expense)
    if (!this.expenses.has(key) || this.expenseDeletions.get(key)) {
      throw new Error('the expense is not on the trip')
    }
  }
}

function inOrderAdded(added: ReadonlyMap<string, Added>): OperationId[] {
  return [...added.values()]
    .toSorted((a, b) => compareTimestamps(a.timestamp, b.timestamp) || compareIds(a.id, b.id))
    .map(({ id }) => id)
}

/** Text that tells the list of each day from the others and from that of Ideas, which is null. */
function listKey(day: OperationId | null): string {
  return day ? idKey(day) : 'ideas'
}
