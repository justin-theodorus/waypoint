import {
  type Operation,
  operationFromJson,
  operationToJson,
  snapshotFromJson,
  snapshotToJson,
} from '@waypoint/core'
import type { Role } from '@/api'
import type { Received, VersionVector } from '@/offline/LocalTrip'
import type { PresenceTabMessage } from '@/presence/TripPresence'
import type { ConnectionStatus } from '@/trip/TripSync'

/**
 * What the tabs that have the same trip open tell each other.
 *
 * What a tab says about a copy means nothing to one with another copy (see LocalTrip.copyId).
 */
export type TabMessage =
  /** What a tab has, when it may have missed something. */
  | { type: 'hello'; copyId: string; versionVector: VersionVector }
  /** Pending operations that a tab has saved. */
  | { type: 'made'; copyId: string; ops: readonly Operation[] }
  /** What the server sent, or what a tab lacks. That may include pending operations. */
  | ({ type: 'received'; copyId: string } & Received)
  /** What the server has stored, as the last sequence number of each replica. */
  | { type: 'acknowledged'; versionVector: VersionVector }
  /** How the tab with the connection is doing, and what else it heard. */
  | {
      type: 'connection'
      connection: ConnectionStatus
      role: Role | null
      isUpdateNeeded: boolean
    }
  /** The user has no access to the trip, and the saved copy is gone. */
  | { type: 'no-access' }
  /** This is the saved copy now. */
  | { type: 'replaced'; copyId: string; isRefused: boolean }
  | PresenceTabMessage

/** Operations go as JSON, because another tab may still run an older version of the app. */
export function writeTabMessage(message: TabMessage): object {
  switch (message.type) {
    case 'made':
      return { ...message, ops: message.ops.map(operationToJson) }
    case 'received': {
      const { snapshot, ops } = message
      return {
        ...message,
        snapshot: snapshot && snapshotToJson(snapshot),
        ops: ops.map(operationToJson),
      }
    }
    default:
      return message
  }
}

/** Read what writeTabMessage wrote, or throw if this version of the app cannot read an operation. */
export function readTabMessage(data: unknown): TabMessage {
  const message = data as TabMessage
  switch (message.type) {
    case 'made':
      return { ...message, ops: message.ops.map(operationFromJson) }
    case 'received': {
      const { snapshot, ops } = message
      return {
        ...message,
        snapshot: snapshot && snapshotFromJson(snapshot),
        ops: ops.map(operationFromJson),
      }
    }
    default:
      return message
  }
}
