import {
  type Day,
  type Deleted,
  type Expense,
  isRepayment,
  type OperationId,
  type Revision,
  type Split,
  type Stop,
  type Traveller,
  type Trip,
} from '../src/index.ts'

/** What a trip shows, as core/vectors writes it. */
export function tripToJson(trip: Trip) {
  return {
    name: trip.name,
    start_date: trip.startDate,
    destination: trip.destination,
    days: trip.days.map(dayToJson),
    ideas: trip.ideas.map(stopToJson),
    travellers: trip.travellers.map(travellerToJson),
    removed_travellers: trip.removedTravellers.map(travellerToJson),
    expenses: trip.expenses.map(expenseToJson),
    balances: trip.balances.map(({ currency, traveller, amount }) => ({
      currency,
      traveller: idToJson(traveller),
      amount,
    })),
  }
}

/** What is deleted, with only the kinds of which something is. */
export function deletedToJson({ days, stops, travellers, expenses }: Deleted) {
  const kinds = {
    days: days.map(dayToJson),
    stops: stops.map(stopToJson),
    travellers: travellers.map(travellerToJson),
    expenses: expenses.map(expenseToJson),
  }
  return Object.fromEntries(Object.entries(kinds).filter(([, found]) => found.length > 0))
}

function dayToJson({ id, date, stops }: Day) {
  return { id: idToJson(id), date, stops: stops.map(stopToJson) }
}

function expenseToJson({ id, revision }: Expense) {
  return {
    id: idToJson(id),
    revision: revisionToJson(revision),
    is_repayment: isRepayment(revision),
  }
}

function stopToJson(stop: Stop) {
  return {
    id: idToJson(stop.id),
    name: stop.name,
    time: stop.time,
    notes: stop.notes,
    link: stop.link,
    location: stop.location && {
      latitude_e6: stop.location.latitudeE6,
      longitude_e6: stop.location.longitudeE6,
    },
    yes_votes: stop.yesVotes,
    no_votes: stop.noVotes,
  }
}

function travellerToJson({ id, name, member }: Traveller) {
  return { id: idToJson(id), name, member }
}

function revisionToJson({ description, amount, currency, payer, split }: Revision) {
  return { description, amount, currency, payer: idToJson(payer), split: splitToJson(split) }
}

function splitToJson(split: Split) {
  if (split.type === 'equal') {
    return { type: split.type, travellers: split.travellers.map(idToJson) }
  }
  const shares = split.shares.map(({ traveller, amount }) => ({
    traveller: idToJson(traveller),
    amount,
  }))
  return { type: split.type, shares }
}

function idToJson(id: OperationId) {
  return { replica_id: id.replicaId, seq: id.seq }
}
