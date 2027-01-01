import type { Locator, Page } from '@playwright/test'
import { expect } from './test.ts'
import { handle } from './trips.ts'

export interface Point {
  x: number
  y: number
}

/** A mouse or a finger. */
export interface Pointer {
  down(at: Point): Promise<void>
  move(to: Point): Promise<void>
  up(): Promise<void>
}

export async function centre(target: Locator) {
  const box = await target.boundingBox()
  if (!box) throw new Error('the element is not visible')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, bottom: box.y + box.height }
}

export const mouseOf = ({ mouse }: Page): Pointer => ({
  down: async ({ x, y }) => {
    await mouse.move(x, y)
    await mouse.down()
  },
  move: ({ x, y }) => mouse.move(x, y, { steps: 5 }),
  up: () => mouse.up(),
})

export async function fingerOn(page: Page): Promise<Pointer> {
  const session = await page.context().newCDPSession(page)
  const send = async (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Point[]) => {
    await session.send('Input.dispatchTouchEvent', { type, touchPoints })
  }
  return {
    down: (at) => send('touchStart', [at]),
    move: (to) => send('touchMove', [to]),
    up: () => send('touchEnd', []),
  }
}

/** What the board tells a screen reader about a move. */
export const announcement = (page: Page) => page.getByRole('status', { name: 'Moves' })

export async function pickUp(page: Page, pointer: Pointer, name: string) {
  // For some milliseconds after a drop, the library does not start another drag.
  await expect(async () => {
    const { x, y } = await centre(handle(page, name))
    await pointer.down({ x, y })
    await pointer.move({ x: x + 10, y })
    try {
      await expect(announcement(page)).toHaveText(/^(Picked up|Day|Ideas|Position)/, {
        timeout: 500,
      })
    } catch (error) {
      await pointer.up()
      throw error
    }
  }).toPass()
}

export async function drag(page: Page, pointer: Pointer, name: string, to: Point) {
  await pickUp(page, pointer, name)
  await pointer.move(to)
  await pointer.up()
}
