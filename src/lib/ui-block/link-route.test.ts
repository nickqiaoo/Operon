import { describe, expect, it } from 'vitest'
import { LINK_CLEARANCE, arrowHead, routeLinks, type UiLinkInput, type UiRect } from './link-route'

const rects = (entries: Record<string, UiRect>) => new Map(Object.entries(entries))
const link = (key: string, from: string, to: string, extra: Partial<UiLinkInput> = {}): UiLinkInput => ({
  key,
  from,
  to,
  ...extra,
})

describe('routeLinks', () => {
  it('draws a straight line where two stacked boxes overlap', () => {
    const [route] = routeLinks(
      [link('l', 'top', 'bottom', { label: 'CAS' })],
      rects({
        top: { x: 100, y: 0, width: 300, height: 50 },
        bottom: { x: 0, y: 110, width: 200, height: 50 },
      }),
    )
    // Overlap is 100..200, so the line runs down its middle.
    expect(route.points).toEqual([
      { x: 150, y: 50 + LINK_CLEARANCE },
      { x: 150, y: 110 - LINK_CLEARANCE },
    ])
    expect(route.label).toMatchObject({ text: 'CAS', x: 158, anchor: 'left' })
    expect([route.startHead, route.endHead]).toEqual([false, true])
  })

  it('bends in the middle of the gap when the boxes barely overlap', () => {
    const [route] = routeLinks(
      [link('l', 'a', 'b')],
      rects({
        a: { x: 0, y: 0, width: 100, height: 40 },
        b: { x: 300, y: 100, width: 100, height: 40 },
      }),
    )
    expect(route.points).toEqual([
      { x: 50, y: 46 },
      { x: 50, y: 70 },
      { x: 350, y: 70 },
      { x: 350, y: 94 },
    ])
  })

  it('merges several links into one box into a bus, labeled once on the shared segment', () => {
    const boxes = rects({
      a: { x: 0, y: 0, width: 100, height: 40 },
      b: { x: 150, y: 0, width: 100, height: 60 },
      c: { x: 300, y: 0, width: 100, height: 40 },
      ctl: { x: 100, y: 120, width: 200, height: 60 },
    })
    const routes = routeLinks(
      [link('1', 'a', 'ctl', { label: 'health' }), link('2', 'b', 'ctl'), link('3', 'c', 'ctl', { label: 'late' })],
      boxes,
    )
    // Every line crosses at the middle between the lowest source (b, bottom 60) and ctl (top 120).
    expect(routes.map((route) => route.points[1].y)).toEqual([90, 90, 90])
    expect(routes.every((route) => route.points.at(-1)?.x === 200)).toBe(true)
    expect(routes[0].label).toMatchObject({ x: 208, anchor: 'left' })
    // The second label cannot share that segment, so it sits on its own drop.
    expect(routes[2].label).toMatchObject({ text: 'late', x: 358 })
  })

  it('runs a U under two boxes side by side, its legs clear of their centers', () => {
    const [route] = routeLinks(
      [link('l', 'meta', 'node', { dir: 'none', label: 'sync' })],
      rects({
        meta: { x: 0, y: 0, width: 200, height: 80 },
        node: { x: 240, y: 0, width: 200, height: 60 },
      }),
    )
    expect(route.points).toEqual([
      { x: 150, y: 86 },
      { x: 150, y: 98 },
      { x: 290, y: 98 },
      { x: 290, y: 66 },
    ])
    expect([route.startHead, route.endHead]).toEqual([false, false])
    expect(route.label).toMatchObject({ x: 220, anchor: 'top' })
  })

  it('keeps from → to order for a link that points up', () => {
    const [route] = routeLinks(
      [link('l', 'low', 'high', { dir: 'both' })],
      rects({
        high: { x: 0, y: 0, width: 100, height: 40 },
        low: { x: 0, y: 100, width: 100, height: 40 },
      }),
    )
    expect(route.points[0].y).toBeGreaterThan(route.points.at(-1)!.y)
    expect([route.startHead, route.endHead]).toEqual([true, true])
  })

  it('skips a link whose end has not arrived, points at itself, or nests', () => {
    const routes = routeLinks(
      [link('1', 'a', 'missing'), link('2', 'a', 'a'), link('3', 'outer', 'a')],
      rects({
        a: { x: 10, y: 10, width: 50, height: 20 },
        outer: { x: 0, y: 0, width: 100, height: 100 },
      }),
    )
    expect(routes).toEqual([])
  })
})

describe('arrowHead', () => {
  it('opens back from the tip along the last segment', () => {
    expect(
      arrowHead([
        { x: 0, y: 0 },
        { x: 0, y: 10 },
      ]),
    ).toBe('M-4.199999999999999 4L0 10L4.199999999999999 4')
    expect(arrowHead([{ x: 0, y: 0 }])).toBeNull()
  })
})
