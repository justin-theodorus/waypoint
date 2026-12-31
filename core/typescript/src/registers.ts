import { compareIds, compareTimestamps, type Operation, type OperationId } from './operations.ts'

/** Last-writer-wins values by key. The later timestamp wins, then the higher replica ID. */
export class Registers<Key extends string, Value> {
  private readonly winners = new Map<Key, { operation: Operation; value: Value }>()

  /** Record the value that this operation gives, unless a later one already won. */
  write(key: Key, value: Value, operation: Operation): void {
    const winner = this.winners.get(key)
    if (!winner || comparePrecedence(operation, winner.operation) > 0) {
      this.winners.set(key, { operation, value })
    }
  }

  get(key: Key): Value | undefined {
    return this.winners.get(key)?.value
  }

  values(): Value[] {
    return [...this.winners.values()].map((winner) => winner.value)
  }

  /** The operations that gave the current values. */
  winnerIds(): OperationId[] {
    return [...this.winners.values()].map((winner) => winner.operation.id)
  }
}

/** The order in which last-writer-wins values are written, so that the last one wins. */
export function comparePrecedence(a: Operation, b: Operation): number {
  return compareTimestamps(a.timestamp, b.timestamp) || compareIds(a.id, b.id)
}
