const FIRST_LIMIT_MS = 2_000
const LAST_LIMIT_MS = 30_000
// A shorter connection counts as another failure. Otherwise one that keeps breaking would be
// opened again quickly each time.
const STEADY_MS = 10_000

/**
 * How long to wait before connecting again.
 *
 * Each wait is drawn at random below a limit that doubles, so that the replicas of a server that
 * stopped come back spread out, and less often the longer it takes (ADR 0023).
 */
export class Backoff {
  private failures = 0
  private connectedAt: number | null = null

  noteConnected(): void {
    this.connectedAt = Date.now()
  }

  nextDelayMs(): number {
    if (this.connectedAt !== null && Date.now() - this.connectedAt >= STEADY_MS) this.reset()
    this.connectedAt = null
    const limit = Math.min(LAST_LIMIT_MS, FIRST_LIMIT_MS * 2 ** this.failures)
    this.failures += 1
    return Math.random() * limit
  }

  reset(): void {
    this.failures = 0
  }
}
