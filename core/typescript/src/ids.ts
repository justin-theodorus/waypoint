const HEX_ID = /^[0-9a-f]+$/

/** Whether value is written the way operations write IDs: lowercase hexadecimal (ADR 0009). */
export function isHexId(value: string): boolean {
  return HEX_ID.test(value)
}
