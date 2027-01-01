import { describe, expect, it } from 'vitest'
import { InvalidOperationError, type Operation, type OperationId, Replica } from '../src/index.ts'
import { ALICE, BOB, exchange } from './exchange.ts'

const UNKNOWN: OperationId = { replicaId: 'c', seq: 1 }
const KYOTO = { latitudeE6: 35_011_600, longitudeE6: 135_768_100 }

/** Two replicas that both have two stops on Monday, one on Tuesday and one in Ideas. */
function makeReplicas() {
  const a = new Replica('a', ALICE)
  const b = new Replica('b', BOB)
  const monday = a.addDay({ after: null, nowMs: 1 }).id
  const tuesday = a.addDay({ after: monday, nowMs: 1 }).id
  const first = a.addStop({ day: monday, after: null, nowMs: 1 }).id
  const second = a.addStop({ day: monday, after: first, nowMs: 1 }).id
  const third = a.addStop({ day: tuesday, after: null, nowMs: 1 }).id
  const idea = a.addStop({ day: null, after: null, nowMs: 1 }).id
  exchange(a, b)
  return { a, b, monday, tuesday, first, second, third, idea }
}

/** The stops of each day in order, with Ideas last. */
function layout(replica: Replica) {
  const { days, ideas } = replica.trip()
  return [...days.map((day) => day.stops), ideas].map((stops) => stops.map((stop) => stop.id))
}

describe('stops', () => {
  it('can be added anywhere in a day or Ideas', () => {
    const { a, b, monday, first, second, third, idea } = makeReplicas()

    const front = a.addStop({ day: monday, after: null, nowMs: 1 }).id
    const middle = a.addStop({ day: monday, after: first, nowMs: 1 }).id
    const end = a.addStop({ day: monday, after: second, nowMs: 1 }).id
    const otherIdea = a.addStop({ day: null, after: idea, nowMs: 1 }).id
    exchange(a, b)

    expect(layout(a)).toStrictEqual([
      [front, first, middle, second, end],
      [third],
      [idea, otherIdea],
    ])
    expect(layout(b)).toStrictEqual(layout(a))
  })

  it('move in one operation, within a day, to another day and to Ideas', () => {
    const { a, b, monday, tuesday, first, second, third, idea } = makeReplicas()

    a.moveStop(first, { day: monday, after: second, nowMs: 1 })
    expect(layout(a)).toStrictEqual([[second, first], [third], [idea]])
    a.moveStop(first, { day: tuesday, after: null, nowMs: 1 })
    expect(layout(a)).toStrictEqual([[second], [first, third], [idea]])

    exchange(a, b)
    const before = a.versionVector()
    const move = a.moveStop(first, { day: null, after: idea, nowMs: 1 })
    expect(a.missingFrom(before)).toStrictEqual([move])
    b.receive([move])
    expect(layout(a)).toStrictEqual([[second], [third], [idea, first]])
    expect(layout(b)).toStrictEqual(layout(a))
  })

  it('stay in order when one moves after itself', () => {
    const { a, monday, first } = makeReplicas()
    const before = layout(a)

    a.moveStop(first, { day: monday, after: first, nowMs: 1 })

    expect(layout(a)).toStrictEqual(before)
  })

  it('show the details that were set, until they are cleared', () => {
    const { a, idea } = makeReplicas()
    const empty = a.trip().ideas[0]
    expect(empty).toStrictEqual({
      id: idea,
      name: null,
      time: null,
      notes: null,
      link: null,
      location: null,
      yesVotes: [],
      noVotes: [],
    })

    a.setStopField(idea, 'name', 'Ramen', { nowMs: 1 })
    a.setStopField(idea, 'time', '19:30', { nowMs: 1 })
    a.setStopField(idea, 'notes', 'Cash only', { nowMs: 1 })
    a.setStopField(idea, 'link', 'https://example.com', { nowMs: 1 })
    a.setStopLocation(idea, KYOTO, { nowMs: 1 })
    expect(a.trip().ideas[0]).toStrictEqual({
      ...empty,
      name: 'Ramen',
      time: '19:30',
      notes: 'Cash only',
      link: 'https://example.com',
      location: KYOTO,
    })

    for (const field of ['name', 'time', 'notes', 'link'] as const) {
      a.setStopField(idea, field, null, { nowMs: 1 })
    }
    a.setStopLocation(idea, null, { nowMs: 1 })
    expect(a.trip().ideas[0]).toStrictEqual(empty)
  })

  it('can be deleted and restored, with the changes made meanwhile', () => {
    const { a, b, tuesday, first, second, third, idea } = makeReplicas()

    a.deleteStop(idea, { nowMs: 5000 })
    b.moveStop(idea, { day: tuesday, after: third, nowMs: 9000 })
    exchange(a, b)
    expect(layout(a)).toStrictEqual([[first, second], [third], []])

    a.restoreStop(idea, { nowMs: 1 })
    exchange(a, b)
    expect(layout(a)).toStrictEqual([[first, second], [third, idea], []])
    expect(layout(b)).toStrictEqual(layout(a))
  })

  it('of a deleted day are in Ideas, where others can be put between them', () => {
    const { a, monday, first, second, third, idea } = makeReplicas()
    a.deleteDay(monday, { nowMs: 1 })

    const added = a.addStop({ day: null, after: first, nowMs: 1 }).id
    expect(layout(a)).toStrictEqual([[third], [idea, first, added, second]])

    a.restoreDay(monday, { nowMs: 1 })
    expect(layout(a)).toStrictEqual([[first, second], [third], [idea, added]])
  })

  it('are found by an ID that is equal but not the same object', () => {
    const { a, monday, first, second } = makeReplicas()

    a.moveStop({ ...first }, { day: { ...monday }, after: { ...second }, nowMs: 1 })

    expect(layout(a)[0]).toStrictEqual([second, first])
  })

  it.each<[string, (replica: Replica, stop: OperationId) => Operation]>([
    ['move', (replica, stop) => replica.moveStop(stop, { day: null, after: null, nowMs: 1 })],
    ['follow', (replica, stop) => replica.addStop({ day: null, after: stop, nowMs: 1 })],
    ['set a field', (replica, stop) => replica.setStopField(stop, 'name', 'Ramen', { nowMs: 1 })],
    ['set the location', (replica, stop) => replica.setStopLocation(stop, KYOTO, { nowMs: 1 })],
    ['vote', (replica, stop) => replica.setVote(stop, true, { nowMs: 1 })],
    ['delete', (replica, stop) => replica.deleteStop(stop, { nowMs: 1 })],
  ])('that are not on the trip are refused: %s', (_, change) => {
    const { a, idea } = makeReplicas()
    a.deleteStop(idea, { nowMs: 1 })
    const before = a.versionVector()

    for (const missing of [idea, UNKNOWN]) {
      expect(() => change(a, missing)).toThrow('stop is not on the trip')
    }

    expect(a.versionVector()).toStrictEqual(before)
  })

  it('cannot be put in a day that is not on the trip', () => {
    const { a, monday, idea } = makeReplicas()
    a.deleteDay(monday, { nowMs: 1 })

    for (const day of [monday, UNKNOWN]) {
      const placement = { day, after: null, nowMs: 1 }
      expect(() => a.addStop(placement)).toThrow('day is not on the trip')
      expect(() => a.moveStop(idea, placement)).toThrow('day is not on the trip')
    }
  })

  it('cannot be put after one that is somewhere else', () => {
    const { a, monday, first, third, idea } = makeReplicas()

    for (const [day, after] of [
      [monday, third],
      [monday, idea],
      [null, first],
    ] as const) {
      expect(() => a.addStop({ day, after, nowMs: 1 })).toThrow('somewhere else')
    }
  })

  it('that are not deleted cannot be restored', () => {
    const { a, idea } = makeReplicas()

    for (const stop of [idea, UNKNOWN]) {
      expect(() => a.restoreStop(stop, { nowMs: 1 })).toThrow('not deleted')
    }
  })

  it('refuse a detail that is not valid, and use no sequence number', () => {
    const { a, idea } = makeReplicas()
    const before = a.versionVector()

    expect(() => a.setStopField(idea, 'time', '9:30', { nowMs: 1 })).toThrow(InvalidOperationError)
    expect(() => a.setStopLocation(idea, { ...KYOTO, latitudeE6: 35.01 }, { nowMs: 1 })).toThrow(
      InvalidOperationError,
    )

    expect(a.versionVector()).toStrictEqual(before)
  })

  it('at the same place are sorted by ID, and adding thousands there stays quick', () => {
    const { a, monday } = makeReplicas()
    const made = a.addStop({ day: monday, after: null, nowMs: 1 })
    const count = 30_000
    // Backwards for half of the replicas, so that they go first, last and in between.
    const copies = Array.from({ length: count }, (_, index) => ({
      ...made,
      id: {
        replicaId: (index % 2 === 0 ? index : 2 * count - index).toString(16).padStart(32, '0'),
        seq: 1,
      },
    }))
    const reader = new Replica('b', BOB)
    reader.receive(a.missingFrom({}))

    reader.receive(copies)

    const ids = layout(reader)[0]?.map(({ replicaId }) => replicaId) ?? []
    const added = ids.filter((id) => id.length === 32)
    expect(added).toHaveLength(count)
    expect(added).toStrictEqual(added.toSorted())
  })
})

describe('votes', () => {
  it('count once per user, can be changed and can be taken back', () => {
    const { a, b, idea } = makeReplicas()
    const votes = () => a.trip().ideas.map(({ yesVotes, noVotes }) => ({ yesVotes, noVotes }))

    a.setVote(idea, true, { nowMs: 1 })
    b.setVote(idea, true, { nowMs: 1 })
    exchange(a, b)
    expect(votes()).toStrictEqual([{ yesVotes: [ALICE, BOB], noVotes: [] }])

    a.setVote(idea, false, { nowMs: 1 })
    expect(votes()).toStrictEqual([{ yesVotes: [BOB], noVotes: [ALICE] }])

    a.setVote(idea, null, { nowMs: 1 })
    expect(votes()).toStrictEqual([{ yesVotes: [BOB], noVotes: [] }])
  })
})
