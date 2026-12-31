import { describe, expect, it } from 'vitest'
import { isHexId } from '../src/index.ts'

describe('isHexId', () => {
  it.each(['0', 'deadbeef', '0123456789abcdef'])('accepts lowercase hexadecimal %j', (value) => {
    expect(isHexId(value)).toBe(true)
  })

  it.each(['', 'DEADBEEF', '0x1f', 'xyz', 'dead beef', 'beef\n', '\uff11'])(
    'rejects %j',
    (value) => {
      expect(isHexId(value)).toBe(false)
    },
  )
})
