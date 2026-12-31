import type { OperationId, Stop, Trip } from '../src/index.ts'

/** What a trip shows, as core/vectors writes it. */
export function tripToJson(trip: Trip) {
  return {
    name: trip.name,
    start_date: trip.startDate,
    destination: trip.destination,
    days: trip.days.map((day) => ({
      id: idToJson(day.id),
      date: day.date,
      stops: day.stops.map(stopToJson),
    })),
    ideas: trip.ideas.map(stopToJson),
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

function idToJson(id: OperationId) {
  return { replica_id: id.replicaId, seq: id.seq }
}
