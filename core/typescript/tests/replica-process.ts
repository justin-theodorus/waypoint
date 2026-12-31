// Replicas for a test in another language to drive, one JSON request and one JSON answer a line.
//
// A request is [name, method, arguments]: the name of a replica, a method of Replica and what to
// call it with. The method "start" makes that replica, "reset" forgets all of them, and
// "combineSnapshots" needs none. The answer is {"result": ...} or {"error": message}. Operations,
// snapshots and trips are written as in core/vectors, and everything else as Replica takes it.
import { createInterface } from 'node:readline'
import {
  type Operation,
  operationFromJson,
  operationToJson,
  Replica,
  type ServerClock,
  snapshotFromJson,
  snapshotToJson,
} from '../src/index.ts'
import { deletedToJson, tripToJson } from './trip-json.ts'

type LocalChange = Exclude<
  keyof Replica,
  'receive' | 'restamp' | 'trip' | 'deleted' | 'versionVector' | 'missingFrom' | 'snapshot'
>

const replicas = new Map<string, Replica>()

function start(name: string, [replicaId, author, snapshot]: unknown[]): null {
  const from = snapshot === null ? undefined : snapshotFromJson(snapshot)
  replicas.set(name, new Replica(replicaId as string, author as string, from))
  return null
}

function call(replica: Replica, method: string, args: unknown[]): unknown {
  switch (method) {
    case 'receive':
      replica.receive((args[0] as unknown[]).map(operationFromJson))
      return null
    case 'restamp': {
      const operations = (args[0] as unknown[]).map(operationFromJson)
      return replica.restamp(operations, args[1] as ServerClock).map(operationToJson)
    }
    case 'trip':
      return tripToJson(replica.trip())
    case 'deleted':
      return deletedToJson(replica.deleted())
    case 'versionVector':
      return replica.versionVector()
    case 'missingFrom':
      return replica.missingFrom(args[0] as Record<string, number>).map(operationToJson)
    case 'snapshot':
      return snapshotToJson(replica.snapshot())
    default: {
      const change = replica[method as LocalChange] as (...args: unknown[]) => Operation
      return operationToJson(change.apply(replica, args))
    }
  }
}

function answer(line: string): unknown {
  const [name, method, args] = JSON.parse(line) as [string, string, unknown[]]
  if (method === 'reset') {
    replicas.clear()
    return null
  }
  if (method === 'start') return start(name, args)
  if (method === 'combineSnapshots') {
    const [first, second] = args.map(snapshotFromJson)
    if (!first || !second) throw new Error('it takes two snapshots')
    return snapshotToJson(Replica.combineSnapshots(first, second))
  }
  const replica = replicas.get(name)
  if (!replica) throw new Error(`there is no replica ${name}`)
  return call(replica, method, args)
}

for await (const line of createInterface({ input: process.stdin })) {
  let response
  try {
    response = { result: answer(line) }
  } catch (error) {
    response = { error: String(error) }
  }
  process.stdout.write(`${JSON.stringify(response)}\n`)
}
