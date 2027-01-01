import { compareIds, idKey, type OperationId, type Place } from './operations.ts'

/** What hangs from a place, sorted by ID. */
interface Children {
  readonly left: PlaceNode[]
  readonly right: PlaceNode[]
}

interface PlaceNode extends Children {
  readonly id: OperationId
}

/**
 * Places in an order that every replica agrees on, whatever order they arrive in (ADR 0005).
 *
 * The places form a tree, read by visiting the left children of a place, the place itself and then
 * its right children. Places are never removed, because others may hang from them.
 */
export class FugueList {
  private readonly start: Children = { left: [], right: [] }
  private readonly nodes = new Map<string, PlaceNode>()

  /** Add a place and return true, or return false if its parent is not here. */
  add(id: OperationId, place: Place): boolean {
    const parent = this.find(place.parent)
    if (!parent) return false
    const node: PlaceNode = { id, left: [], right: [] }
    const siblings = parent[place.side]
    siblings.splice(indexFor(id, siblings), 0, node)
    this.nodes.set(idKey(id), node)
    return true
  }

  /** Where to add a place so that it comes directly after this one, or first if null. */
  placeAfter(id: OperationId | null): Place {
    let following = this.find(id)?.right[0]
    if (!following) return { parent: id, side: 'right' }
    while (following.left[0]) following = following.left[0]
    return { parent: following.id, side: 'left' }
  }

  *[Symbol.iterator](): Generator<OperationId> {
    // Not recursive, because places added one after another make the tree deep.
    const pending = this.start.right.toReversed().map((node) => ({ node, isLeftDone: false }))
    let next
    while ((next = pending.pop())) {
      const { node, isLeftDone } = next
      if (isLeftDone) yield node.id
      else pending.push({ node, isLeftDone: true })
      const children = isLeftDone ? node.right : node.left
      for (const child of children.toReversed()) pending.push({ node: child, isLeftDone: false })
    }
  }

  private find(id: OperationId | null): Children | undefined {
    return id ? this.nodes.get(idKey(id)) : this.start
  }
}

/** Where this ID goes among places sorted by ID. By halves, because a changed app can add many. */
function indexFor(id: OperationId, sorted: readonly PlaceNode[]): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >>> 1
    const other = sorted[middle]
    if (other && compareIds(id, other.id) > 0) low = middle + 1
    else high = middle
  }
  return low
}
