import { dateAfter } from './dates.ts'
import { FugueList } from './fugue.ts'
import { isHexId } from './ids.ts'
import {
  type Change,
  compareTimestamps,
  FORMAT_VERSION,
  idKey,
  nextTimestamp,
  type Operation,
  operationFromJson,
  type OperationId,
  operationToJson,
  type Place,
  references,
  type Timestamp,
  type TripField,
} from './operations.ts'
import { Registers } from './registers.ts'

/**
 * A day that is on the trip.
 *
 * Its date is null until the trip has a start date, and past the last one a calendar can write.
 */
export interface Day {
  readonly id: OperationId
  readonly date: string | null
}

/** What a trip says now, with its days in order. A field is null until someone sets it. */
export interface Trip {
  readonly name: string | null
  readonly startDate: string | null
  readonly destination: string | null
  readonly days: readonly Day[]
}

/** When a change is made: the wall clock in milliseconds since the Unix epoch. */
export interface ChangeTime {
  readonly nowMs: number
}

/** Where a day goes: directly after another one, or first if after is null. */
export interface DayPlacement extends ChangeTime {
  readonly after: OperationId | null
}

/**
 * One replica's copy of one trip.
 *
 * Sequence numbers and version vectors belong to the trip, so a replica that holds several trips
 * counts from 1 in each. To reopen a saved replica, receive its saved operations before making a
 * change. Otherwise the change would reuse a sequence number.
 */
export class Replica {
  private readonly replicaId: string
  private readonly author: string
  private latest: Timestamp = { wallMs: 0, counter: 0 }
  private readonly vector = new Map<string, number>()
  // In the order they were applied, so nothing comes before an operation it depends on.
  private readonly applied: Operation[] = []
  // Held operations, under the first missing operation that each one waits for.
  private readonly held = new Map<string, Map<string, Operation>>()
  private readonly fields = new Registers<TripField, string>()
  private readonly dayPlaces = new FugueList()
  // Which place each day is in. The other places in the list are empty.
  private readonly dayPositions = new Registers<string, { day: OperationId; place: OperationId }>()
  private readonly dayDeletions = new Registers<string, boolean>()

  constructor(replicaId: string, author: string) {
    if (!isHexId(replicaId) || !isHexId(author)) {
      throw new Error('replicaId and author must be lowercase hexadecimal')
    }
    this.replicaId = replicaId
    this.author = author
  }

  /** Change a field here and return the operation to send to the other replicas. */
  setTripField(field: TripField, value: string, { nowMs }: ChangeTime): Operation {
    return this.change({ type: 'set_trip_field', field, value }, nowMs)
  }

  /** Add a day. The ID of the returned operation is the ID of the day. */
  addDay({ after, nowMs }: DayPlacement): Operation {
    return this.change({ type: 'add_day', place: this.placeAfter(after) }, nowMs)
  }

  moveDay(day: OperationId, { after, nowMs }: DayPlacement): Operation {
    this.requireDay(day)
    return this.change({ type: 'move_day', day, place: this.placeAfter(after) }, nowMs)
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

  trip(): Trip {
    const startDate = this.fields.get('start_date') ?? null
    return {
      name: this.fields.get('name') ?? null,
      startDate,
      destination: this.fields.get('destination') ?? null,
      days: this.shownDays().map((id, index) => ({
        id,
        date: startDate === null ? null : dateAfter(startDate, index),
      })),
    }
  }

  /** The last sequence number applied from each replica. Held operations do not count. */
  versionVector(): Record<string, number> {
    return Object.fromEntries(this.vector)
  }

  /** The operations applied here that a replica with this version vector does not have. */
  missingFrom(versionVector: Readonly<Record<string, number>>): Operation[] {
    return this.applied.filter(({ id }) => id.seq > (versionVector[id.replicaId] ?? 0))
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
    const { id, timestamp, change } = operation
    this.vector.set(id.replicaId, id.seq)
    if (compareTimestamps(timestamp, this.latest) > 0) this.latest = timestamp
    this.applied.push(operation)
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
      default:
        change satisfies never
    }
  }

  private putDay(day: OperationId, place: Place, operation: Operation): void {
    // Throwing here would block the replica that made it, so it has no effect instead.
    if (!this.dayPlaces.add(operation.id, place)) return
    this.dayPositions.write(idKey(day), { day, place: operation.id }, operation)
  }

  private shownDays(): OperationId[] {
    const dayIn = new Map(
      this.dayPositions
        .values()
        .filter(({ day }) => !this.dayDeletions.get(idKey(day)))
        .map(({ day, place }) => [idKey(place), day]),
    )
    return [...this.dayPlaces].flatMap((place) => dayIn.get(idKey(place)) ?? [])
  }

  /** Throw unless the day is on the trip, and return its place. */
  private requireDay(day: OperationId): OperationId {
    const position = this.dayPositions.get(idKey(day))
    if (!position || this.dayDeletions.get(idKey(day))) {
      throw new Error('the day is not on the trip')
    }
    return position.place
  }

  private placeAfter(day: OperationId | null): Place {
    return this.dayPlaces.placeAfter(day && this.requireDay(day))
  }
}
