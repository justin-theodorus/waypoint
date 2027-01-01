import type { OperationId } from '@waypoint/core'
import {
  isSamePresence,
  NOWHERE,
  type Pointer,
  type Presence,
  type Target,
} from '@/presence/presence'

const SHOW_INTERVAL_MS = 100
/** Half of what is between two days. */
const DAY_MARGIN_PX = 8
const ON_BOARD = '[data-day], [data-stop], [data-board]'

interface Point {
  readonly x: number
  readonly y: number
}

/** What says where the user is, which is whatever they used last. */
type Clue =
  | { readonly by: 'mouse' | 'finger'; readonly point: Point }
  /** They tapped it, or went there with the keyboard. */
  | { readonly by: 'element'; readonly target: Target | null }
  /** They scrolled with a finger, so they are on what is in the middle of the screen. */
  | { readonly by: 'view' }

/** What the board knows that the page does not show. */
export interface Doing {
  readonly dragging: Target | null
  /** The stop in the editor, which covers the board. */
  readonly opened: Target | null
  /** Whether the others see the user's pointer. */
  readonly canPoint: boolean
}

/** Finds out which day or stop the user is on, and tells it at a limited rate. */
export class PlaceFinder {
  private readonly show: (presence: Presence) => void
  private doing: Doing = { dragging: null, opened: null, canPoint: false }
  private clue: Clue = isTouchScreen() ? { by: 'view' } : { by: 'element', target: null }
  private isTouch = isTouchScreen()
  private isKeyboard = false
  private last: Presence | null = null
  private shownAt = 0
  private waiting: ReturnType<typeof setTimeout> | undefined

  constructor(show: (presence: Presence) => void) {
    this.show = show
  }

  /** Returns a function that stops it. */
  start(): () => void {
    const listeners = new AbortController()
    const options = { capture: true, passive: true, signal: listeners.signal }
    window.addEventListener('pointermove', this.onPointerMove, options)
    window.addEventListener('pointerdown', this.onPointerDown, options)
    window.addEventListener('keydown', () => (this.isKeyboard = true), options)
    window.addEventListener('focusin', this.onFocus, options)
    window.addEventListener('scroll', this.onScroll, options)
    window.addEventListener('resize', this.update, options)
    // It may have shown another part of the trip.
    window.addEventListener('click', this.update, options)
    document.documentElement.addEventListener('pointerleave', this.onPointerLeave, options)
    document.addEventListener('visibilitychange', this.onVisibilityChange, options)
    this.update()
    return () => {
      listeners.abort()
      clearTimeout(this.waiting)
      this.waiting = undefined
    }
  }

  setDoing(doing: Doing): void {
    this.doing = doing
    this.update()
  }

  /** Look again soon, because the board may have changed. */
  private readonly update = (): void => {
    if (this.waiting !== undefined) return
    const wait = Math.max(0, this.shownAt + SHOW_INTERVAL_MS - performance.now())
    this.waiting = setTimeout(() => this.showNow(), wait)
  }

  private showNow(): void {
    clearTimeout(this.waiting)
    this.waiting = undefined
    this.shownAt = performance.now()
    const presence = this.find()
    if (this.last && isSamePresence(presence, this.last)) return
    this.last = presence
    this.show(presence)
  }

  private find(): Presence {
    // Whoever looks at something else is connected, but not on a day.
    if (document.visibilityState === 'hidden') return NOWHERE
    const { dragging, opened, canPoint } = this.doing
    const { clue } = this
    if (dragging && clue.by !== 'mouse' && clue.by !== 'finger')
      return { place: dragging, dragging, pointer: null }
    if (opened) return { place: opened, dragging: null, pointer: null }
    switch (clue.by) {
      case 'mouse':
      case 'finger': {
        const found = this.under(clue.point, dragging !== null)
        const hasPointer = canPoint && clue.by === 'mouse'
        return { ...found, dragging, pointer: hasPointer ? found.pointer : null }
      }
      case 'element':
        return { place: clue.target, dragging, pointer: null }
      case 'view':
        return { place: this.inTheMiddle(), dragging, pointer: null }
    }
  }

  /** What is at a point on the screen, looking through what is being dragged. */
  private under(point: Point, isDragging: boolean): Pick<Presence, 'place' | 'pointer'> {
    const elements = document.elementsFromPoint(point.x, point.y)
    const top = isDragging ? elements.find((each) => each.closest(ON_BOARD)) : elements[0]
    const element = top?.closest<HTMLElement>(ON_BOARD)
    if (!element) return { place: null, pointer: null }
    const target = targetOf(element)
    // Between two days, or over Ideas. Only the first is no reason to leave a day.
    if (!target)
      return { place: top === element ? (this.last?.place ?? null) : null, pointer: null }
    return { place: target, pointer: pointerOn(element, point) }
  }

  private inTheMiddle(): Target | null {
    const middle = window.innerWidth / 2
    const day = [...document.querySelectorAll<HTMLElement>('[data-day]')].find((each) => {
      const { left, right, width } = each.getBoundingClientRect()
      return width > 0 && left - DAY_MARGIN_PX <= middle && middle < right + DAY_MARGIN_PX
    })
    return day ? targetOf(day) : null
  }

  private readonly onPointerMove = ({ pointerType, clientX, clientY }: PointerEvent): void => {
    const isFinger = pointerType === 'touch'
    if (isFinger && !this.doing.dragging) return
    this.clue = { by: isFinger ? 'finger' : 'mouse', point: { x: clientX, y: clientY } }
    this.isTouch = isFinger
    this.update()
  }

  private readonly onPointerDown = ({ pointerType, target }: PointerEvent): void => {
    this.isKeyboard = false
    this.isTouch = pointerType === 'touch'
    if (this.isTouch) this.setElement(target)
  }

  private readonly onPointerLeave = (): void => {
    if (this.clue.by !== 'mouse') return
    this.clue = { by: 'element', target: this.last?.place ?? null }
    this.update()
  }

  private readonly onFocus = ({ target }: FocusEvent): void => {
    if (this.isKeyboard) this.setElement(target)
  }

  private setElement(element: EventTarget | null): void {
    const board = element instanceof Element ? element.closest<HTMLElement>(ON_BOARD) : null
    const target = board && targetOf(board)
    // A tap beside the days, as on a button of the editor, does not take anyone off them.
    this.clue = target || !this.isTouch ? { by: 'element', target } : { by: 'view' }
    this.update()
  }

  private readonly onScroll = (): void => {
    if (this.isTouch && !this.doing.dragging) this.clue = { by: 'view' }
    this.update()
  }

  private readonly onVisibilityChange = (): void => {
    // At once, because a phone may suspend the page before a timer ends.
    this.showNow()
  }
}

const isTouchScreen = () => matchMedia('(hover: none)').matches

function targetOf({ dataset }: HTMLElement): Target | null {
  if (dataset.stop) return { type: 'stop', id: readKey(dataset.stop) }
  if (dataset.day) return { type: 'day', id: readKey(dataset.day) }
  return null
}

/** Read what idKey wrote. */
function readKey(key: string): OperationId {
  const [replicaId = '', seq] = key.split(':')
  return { replicaId, seq: Number(seq) }
}

function pointerOn(element: Element, { x, y }: Point): Pointer {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { x: asPart((x - left) / width), y: asPart((y - top) / height) }
}

/** Precise enough for any screen, and short to send. */
const asPart = (value: number) => Math.min(Math.max(Math.round(value * 1_000) / 1_000, 0), 1)
