import type { Change, Operation, OperationId, StopField, TripField } from '@waypoint/core'
import { formatDate } from '@/dates'
import { describeRevision, expenseName } from '@/expenses/expenseText'
import { travellerName } from '@/expenses/travellers'
import { DEGREE_E6 } from '@/map/location'

/** What to call the things that a change is about. */
export interface ChangeWords {
  readonly stop: (stop: OperationId) => string
  readonly traveller: (traveller: OperationId) => string
  readonly expense: (expense: OperationId) => string
  /** A traveller in the text of an expense. */
  readonly labelOf: (traveller: OperationId) => string
  /** Who a traveller is linked to, or null to leave that out. */
  readonly member: (userId: string) => string | null
  /** The day as part of a sentence, or Ideas if it is null. */
  readonly day: (day: OperationId | null) => string
  /** What follows "a day", to say which one was added or restored. */
  readonly whichDay: (day: OperationId) => string
  /** What follows "moved". */
  readonly movedDay: (day: OperationId) => string
  /** What follows "deleted". */
  readonly deletedDay: (day: OperationId) => string
}

export interface ChangeText {
  /** What someone did, to follow their name. */
  readonly action: string
  /** What they set something to, or null if there is nothing to say or if they cleared it. */
  readonly value: string | null
}

export const TRIP_FIELD_NAMES: Record<TripField, string> = {
  name: 'the name of the trip',
  destination: 'the destination',
  start_date: 'the start date',
}
export const STOP_FIELD_NAMES: Record<StopField, string> = {
  name: 'the name',
  time: 'the time',
  notes: 'the notes',
  link: 'the link',
}

/** Put a change into words. */
export function describeChange({ id, change }: Operation, words: ChangeWords): ChangeText {
  const done = (action: string, value: string | null = null): ChangeText => ({ action, value })
  const set = (what: string, value: string | null) =>
    done(value === null ? `removed ${what}` : `changed ${what}`, value)

  switch (change.type) {
    case 'set_trip_field':
      return set(TRIP_FIELD_NAMES[change.field], tripFieldValue(change))
    case 'add_day':
      return done(`added a day${words.whichDay(id)}`)
    case 'move_day':
      return done(`moved ${words.movedDay(change.day)}`)
    case 'delete_day':
      return done(`deleted ${words.deletedDay(change.day)}`)
    case 'restore_day':
      return done(`restored a deleted day${words.whichDay(change.day)}`)
    case 'add_stop':
      return done(`added ${words.stop(id)} to ${words.day(change.day)}`)
    case 'move_stop':
      return done(`moved ${words.stop(change.stop)} to ${words.day(change.day)}`)
    case 'set_stop_field':
      return set(`${STOP_FIELD_NAMES[change.field]} of ${words.stop(change.stop)}`, change.value)
    case 'set_stop_location': {
      const { location } = change
      const value =
        location && `${location.latitudeE6 / DEGREE_E6}, ${location.longitudeE6 / DEGREE_E6}`
      return set(`the location of ${words.stop(change.stop)}`, value)
    }
    case 'set_vote':
      return done(`${describeVote(change.value)} ${words.stop(change.stop)}`)
    case 'delete_stop':
      return done(`deleted ${words.stop(change.stop)}`)
    case 'restore_stop':
      return done(`restored ${words.stop(change.stop)}`)
    case 'add_traveller':
      return done(`added the traveller ${travellerName(change)}`)
    case 'set_traveller_name':
      return set(`the name of ${words.traveller(change.traveller)}`, change.name)
    case 'set_traveller_member':
      return change.member === null
        ? done(`unlinked ${words.traveller(change.traveller)} from a member`)
        : done(
            `linked ${words.traveller(change.traveller)} to a member`,
            words.member(change.member),
          )
    case 'delete_traveller':
      return done(`removed ${words.traveller(change.traveller)} from the travellers`)
    case 'restore_traveller':
      return done(`restored ${words.traveller(change.traveller)} to the travellers`)
    case 'add_expense':
      return done(
        `added the expense ${expenseName(change.revision)}`,
        describeRevision(change.revision, words.labelOf),
      )
    case 'correct_expense':
      return done(
        `corrected the expense ${words.expense(change.expense)}`,
        `${expenseName(change.revision)}: ${describeRevision(change.revision, words.labelOf)}`,
      )
    case 'delete_expense':
      return done(`deleted the expense ${words.expense(change.expense)}`)
    case 'restore_expense':
      return done(`restored the expense ${words.expense(change.expense)}`)
  }
}

const tripFieldValue = ({ field, value }: Extract<Change, { type: 'set_trip_field' }>) =>
  field === 'start_date' ? formatDate(value) : value

function describeVote(value: boolean | null): string {
  if (value === null) return 'took back the vote on'
  return value ? 'voted yes on' : 'voted no on'
}
