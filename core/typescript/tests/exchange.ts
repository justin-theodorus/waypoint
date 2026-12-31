import type { Replica } from '../src/index.ts'

export const ALICE = 'a11ce0'
export const BOB = 'b0b000'

export function exchange(first: Replica, second: Replica) {
  second.receive(first.missingFrom(second.versionVector()))
  first.receive(second.missingFrom(first.versionVector()))
}
