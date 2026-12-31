const ANSWER_TIMEOUT_MS = 1_000

interface Handlers {
  /** The connection to the server belongs to this tab from now on. */
  onElected(): void
  onDeposed(): void
  /** Another tab posted this. */
  onMessage(message: unknown): void
  /** Earlier messages may not have arrived here. */
  onMayBeBehind(): void
}

type ElectionMessage =
  | { readonly type: 'who-leads' }
  /** It can stay unless a visible tab needs the connection more. */
  | { readonly type: 'leading'; readonly canStay: boolean; readonly isNew: boolean }

/**
 * The tabs of this browser that keep the same trip in step. They elect one to hold the connection,
 * and post messages to each other (ADR 0018).
 *
 * The elected tab holds a lock, which the browser passes on when the tab closes or crashes. A phone
 * suspends hidden tabs without taking their locks, so a visible tab takes the lock from a hidden
 * one, and from one that does not answer.
 */
export class TripTabs {
  private readonly name: string
  private readonly isInBackground: boolean
  private readonly handlers: Handlers
  private channel: BroadcastChannel | null = null
  /** Gives up the lock, or stops waiting for it. */
  private withdraw: (() => void) | null = null
  private hasLock = false
  private waitingForAnswer: ReturnType<typeof setTimeout> | undefined

  /** In the background no page needs the connection, so it is left to any visible one. */
  constructor(tripId: string, userId: string, isInBackground: boolean, handlers: Handlers) {
    this.name = `waypoint/${userId}/${tripId}`
    this.isInBackground = isInBackground
    this.handlers = handlers
  }

  get isElected(): boolean {
    return this.hasLock
  }

  join(): void {
    if (this.channel) return
    this.channel = new BroadcastChannel(this.name)
    this.channel.addEventListener('message', this.onMessage)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('pageshow', this.stand)
    this.stand()
  }

  leave(): void {
    this.standDown()
    this.channel?.close()
    this.channel = null
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('pagehide', this.onPageHide)
    window.removeEventListener('pageshow', this.stand)
  }

  post(message: object): void {
    this.channel?.postMessage(message)
  }

  private readonly stand = (): void => {
    if (this.withdraw) return
    this.requestLock()
    this.askWhoLeads()
  }

  private standDown(): void {
    if (this.hasLock) this.postElection({ type: 'leading', canStay: false, isNew: false })
    this.hasLock = false
    clearTimeout(this.waitingForAnswer)
    this.withdraw?.()
    this.withdraw = null
  }

  private requestLock({ steal = false } = {}): void {
    this.withdraw?.()
    const withdrawing = new AbortController()
    const { signal } = withdrawing
    this.withdraw = () => withdrawing.abort()
    // Browsers have locks only over HTTPS and on localhost. Without them every tab connects.
    if (!('locks' in navigator)) {
      this.lead()
      return
    }
    navigator.locks
      .request(this.name, steal ? { steal } : { signal }, async () => {
        if (signal.aborted) return
        this.lead()
        await new Promise((release) => signal.addEventListener('abort', release))
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          console.error('The tabs cannot share a connection', error)
          this.lead()
          return
        }
        // Another tab has taken the lock.
        this.hasLock = false
        this.handlers.onDeposed()
        this.requestLock()
        this.askWhoLeads()
      })
  }

  private lead(): void {
    clearTimeout(this.waitingForAnswer)
    this.hasLock = true
    this.sayLeading({ isNew: true })
    this.handlers.onElected()
  }

  private sayLeading({ isNew = false } = {}): void {
    this.postElection({ type: 'leading', canStay: this.needsConnection(), isNew })
  }

  private askWhoLeads(): void {
    this.handlers.onMayBeBehind()
    this.postElection({ type: 'who-leads' })
    clearTimeout(this.waitingForAnswer)
    if (this.hasLock || !isVisible()) return
    this.waitingForAnswer = setTimeout(() => {
      if (isVisible()) this.requestLock({ steal: true })
    }, ANSWER_TIMEOUT_MS)
  }

  private needsConnection(): boolean {
    return isVisible() && !this.isInBackground
  }

  private postElection(message: ElectionMessage): void {
    this.post(message)
  }

  private readonly onMessage = ({ data }: MessageEvent<unknown>): void => {
    if (!isElectionMessage(data)) {
      this.handlers.onMessage(data)
      return
    }
    if (data.type === 'who-leads') {
      if (this.hasLock) this.sayLeading()
      return
    }
    clearTimeout(this.waitingForAnswer)
    // The last one may have died before it told everything, and nobody answered meanwhile.
    if (data.isNew) this.handlers.onMayBeBehind()
    if (!data.canStay && !this.hasLock && this.needsConnection()) this.requestLock({ steal: true })
  }

  private readonly onVisibilityChange = (): void => {
    if (this.hasLock) this.sayLeading()
    else if (isVisible()) this.askWhoLeads()
  }

  /** The browser may keep the page to show it again later, and it must not lead until then. */
  private readonly onPageHide = (): void => {
    const wasElected = this.hasLock
    this.standDown()
    if (wasElected) this.handlers.onDeposed()
  }
}

const isVisible = () => document.visibilityState === 'visible'

function isElectionMessage(data: unknown): data is ElectionMessage {
  const type = typeof data === 'object' && data !== null && 'type' in data ? data.type : null
  return type === 'who-leads' || type === 'leading'
}
