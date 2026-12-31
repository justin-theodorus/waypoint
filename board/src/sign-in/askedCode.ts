const KEY = 'waypoint.asked-code'
// How long a code works, unless the server is set up differently.
const LIFETIME_MS = 10 * 60 * 1_000

/** A code that was sent, and what proves that this browser asked for it. */
export interface AskedCode {
  readonly email: string
  readonly challenge: string
}

/** The code this browser is waiting for. A phone may reload the app while its email is read. */
export function readAskedCode(): AskedCode | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (!isSaved(saved) || Date.now() - saved.askedAtMs > LIFETIME_MS) return null
    return { email: saved.email, challenge: saved.challenge }
  } catch {
    // Without it, the person asks for a new code.
    return null
  }
}

export function saveAskedCode(asked: AskedCode | null): void {
  try {
    if (asked) localStorage.setItem(KEY, JSON.stringify({ ...asked, askedAtMs: Date.now() }))
    else localStorage.removeItem(KEY)
  } catch {
    // The page itself still knows it.
  }
}

function isSaved(value: unknown): value is AskedCode & { askedAtMs: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'email' in value &&
    typeof value.email === 'string' &&
    'challenge' in value &&
    typeof value.challenge === 'string' &&
    'askedAtMs' in value &&
    typeof value.askedAtMs === 'number'
  )
}
