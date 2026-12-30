/**
 * Routes the `link`s of a ```ui block between boxes the layout has already
 * placed. Links never move a box: the building blocks decide where things sit,
 * and lines are drawn over them as right-angled paths.
 *
 * Three shapes, picked from where the two boxes ended up:
 * - one above the other and overlapping enough: a straight vertical line;
 * - one above the other otherwise: down, across at the middle of the gap, down.
 *   Several links into one box share that crossing, so they merge into a bus;
 *   several out of one box fan out from it the same way;
 * - side by side (their heights overlap): a U under both, its legs off center.
 *
 * Pure geometry, so it is tested without a DOM.
 */

export interface UiRect {
  x: number
  y: number
  width: number
  height: number
}

export interface UiPoint {
  x: number
  y: number
}

export type UiLinkDir = 'forward' | 'back' | 'both' | 'none'

export interface UiLinkInput {
  key: string
  from: string
  to: string
  label?: string
  dir?: UiLinkDir
}

export interface UiLinkRoute {
  key: string
  /** From the `from` box to the `to` box, right angles only. */
  points: UiPoint[]
  startHead: boolean
  endHead: boolean
  /** `left`: x is the label's left edge, y its middle. `top`: x is its center, y its top. */
  label?: { text: string; x: number; y: number; anchor: 'left' | 'top' }
}

/** Air between a line's end and the box it touches. */
export const LINK_CLEARANCE = 6
/** Less shared width than this and a vertical line would hug an edge: route with a bend instead. */
const MIN_OVERLAP = 24
/** How far a U drops below the lower of its two boxes. */
const U_DROP = 18
/** Between a line and its label. */
export const LINK_LABEL_GAP = 8

/** Space the layout leaves between two layers a link crosses, and under a row a U runs beneath. */
export const LINK_LAYER_GAP = 44
export const LINK_LAYER_GAP_LABELED = 60
export const LINK_U_SPACE = 28
export const LINK_U_SPACE_LABELED = 46

const right = (rect: UiRect) => rect.x + rect.width
const bottom = (rect: UiRect) => rect.y + rect.height
const centerX = (rect: UiRect) => rect.x + rect.width / 2

const contains = (outer: UiRect, inner: UiRect) =>
  inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer)

/** Drops repeated points, so a bend of zero width does not draw a stub. */
function simplify(points: UiPoint[]): UiPoint[] {
  return points.filter((point, index) => {
    const previous = points[index - 1]
    return !previous || previous.x !== point.x || previous.y !== point.y
  })
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

interface Vertical {
  link: UiLinkInput
  upperId: string
  lowerId: string
  upper: UiRect
  lower: UiRect
  /** The link runs from the lower box up to the upper one. */
  upward: boolean
}

export function routeLinks(links: UiLinkInput[], rects: ReadonlyMap<string, UiRect>): UiLinkRoute[] {
  const verticals: Vertical[] = []
  const sideways: { link: UiLinkInput; a: UiRect; b: UiRect }[] = []

  for (const link of links) {
    const a = rects.get(link.from)
    const b = rects.get(link.to)
    if (!a || !b || link.from === link.to || contains(a, b) || contains(b, a)) continue
    if (bottom(a) <= b.y)
      verticals.push({ link, upperId: link.from, lowerId: link.to, upper: a, lower: b, upward: false })
    else if (bottom(b) <= a.y)
      verticals.push({ link, upperId: link.to, lowerId: link.from, upper: b, lower: a, upward: true })
    else sideways.push({ link, a, b })
  }

  const byLower = groupBy(verticals, (item) => item.lowerId)
  const byUpper = groupBy(verticals, (item) => item.upperId)
  const sharedLabelTaken = new Set<string>()
  const routes: UiLinkRoute[] = []

  for (const item of verticals) {
    const { link, upper, lower } = item
    const top = bottom(upper) + LINK_CLEARANCE
    const end = lower.y - LINK_CLEARANCE
    const into = byLower.get(item.lowerId) ?? []
    const outOf = byUpper.get(item.upperId) ?? []
    const overlapLeft = Math.max(upper.x, lower.x)
    const overlap = Math.min(right(upper), right(lower)) - overlapLeft

    let points: UiPoint[]
    let label: UiLinkRoute['label']
    if (into.length < 2 && overlap >= MIN_OVERLAP) {
      const x = overlapLeft + overlap / 2
      points = [
        { x, y: top },
        { x, y: end },
      ]
      if (link.label) label = { text: link.label, x: x + LINK_LABEL_GAP, y: (top + end) / 2, anchor: 'left' }
    } else {
      // A bus into one box crosses below the lowest of its sources; a fan out of
      // one box crosses above the highest of its targets.
      const elbow =
        into.length >= 2
          ? (Math.max(...into.map((other) => bottom(other.upper))) + lower.y) / 2
          : outOf.length >= 2
            ? (bottom(upper) + Math.min(...outOf.map((other) => other.lower.y))) / 2
            : (bottom(upper) + lower.y) / 2
      const from = centerX(upper)
      const to = centerX(lower)
      points = [
        { x: from, y: top },
        { x: from, y: elbow },
        { x: to, y: elbow },
        { x: to, y: end },
      ]
      if (link.label) {
        // The segment into the box is shared by the whole bus: the first label
        // there, any others on their own drop.
        const shared = into.length < 2 || !sharedLabelTaken.has(item.lowerId)
        if (into.length >= 2 && shared) sharedLabelTaken.add(item.lowerId)
        label = shared
          ? { text: link.label, x: to + LINK_LABEL_GAP, y: (elbow + end) / 2, anchor: 'left' }
          : { text: link.label, x: from + LINK_LABEL_GAP, y: (top + elbow) / 2, anchor: 'left' }
      }
    }

    const dir = link.dir ?? 'forward'
    const toHead = dir === 'forward' || dir === 'both'
    const fromHead = dir === 'back' || dir === 'both'
    const path = simplify(points)
    routes.push({
      key: link.key,
      // Kept in from → to order, so a head always sits where the arrow points.
      points: item.upward ? [...path].reverse() : path,
      startHead: fromHead,
      endHead: toHead,
      label,
    })
  }

  for (const { link, a, b } of sideways) {
    const y = Math.max(bottom(a), bottom(b)) + U_DROP
    // Each leg meets its box a quarter in from the side facing the other box,
    // leaving the center free for the vertical links that leave from there.
    const aIsLeft = centerX(a) <= centerX(b)
    const from = a.x + a.width * (aIsLeft ? 0.75 : 0.25)
    const to = b.x + b.width * (aIsLeft ? 0.25 : 0.75)
    const dir = link.dir ?? 'forward'
    routes.push({
      key: link.key,
      points: [
        { x: from, y: bottom(a) + LINK_CLEARANCE },
        { x: from, y },
        { x: to, y },
        { x: to, y: bottom(b) + LINK_CLEARANCE },
      ],
      startHead: dir === 'back' || dir === 'both',
      endHead: dir === 'forward' || dir === 'both',
      label: link.label ? { text: link.label, x: (from + to) / 2, y: y + 4, anchor: 'top' } : undefined,
    })
  }

  // Input order, so a line keeps its place in the SVG as more arrive.
  const order = new Map(links.map((link, index) => [link.key, index]))
  return routes.sort((first, second) => (order.get(first.key) ?? 0) - (order.get(second.key) ?? 0))
}

/** An open arrowhead at the last point of `points`, as an SVG path. */
export function arrowHead(points: UiPoint[], size = 6): string | null {
  const tip = points.at(-1)
  const before = points.at(-2)
  if (!tip || !before) return null
  const length = Math.hypot(tip.x - before.x, tip.y - before.y)
  if (length === 0) return null
  const ux = (tip.x - before.x) / length
  const uy = (tip.y - before.y) / length
  const back = { x: tip.x - ux * size, y: tip.y - uy * size }
  const spread = size * 0.7
  return `M${back.x - uy * spread} ${back.y + ux * spread}L${tip.x} ${tip.y}L${back.x + uy * spread} ${back.y - ux * spread}`
}
