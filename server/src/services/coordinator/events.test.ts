import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesceWork, WORK_CHANGE_WINDOW_MS } from './events.js'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('work-changed coalescing', () => {
  it('sends ten threads switching tools as one frame per window and always the last change', () => {
    const sent: { id: number; at: number }[] = []
    const work = coalesceWork((id) => sent.push({ id, at: Date.now() }))
    const start = Date.now()
    // Ten threads of one project each switch tools every 50 ms for two seconds: 400 changes.
    let changes = 0
    for (let tick = 0; tick < 40; tick++) {
      for (let thread = 0; thread < 10; thread++) {
        work.change(7)
        changes++
      }
      vi.advanceTimersByTime(50)
    }
    const duringBurst = sent.length
    vi.advanceTimersByTime(WORK_CHANGE_WINDOW_MS * 3)
    expect(changes).toBe(400)
    // One immediate frame, then at most one per window, plus the trailing one.
    expect(duringBurst).toBeLessThanOrEqual(1 + Math.ceil(2000 / WORK_CHANGE_WINDOW_MS))
    expect(sent.length).toBeLessThanOrEqual(2 + Math.ceil(2000 / WORK_CHANGE_WINDOW_MS))
    expect(sent.every((frame) => frame.id === 7)).toBe(true)
    // Periodic updates while it keeps changing, never a gap longer than one window.
    const gaps = sent.slice(1).map((frame, i) => frame.at - sent[i].at)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(WORK_CHANGE_WINDOW_MS)
    // The last change (at 1950 ms) is covered by a frame sent after it.
    expect(sent.at(-1)!.at - start).toBeGreaterThanOrEqual(1950)
    work.dispose()
  })

  it('sends a lone change at once and keeps coordinators independent', () => {
    const sent: number[] = []
    const work = coalesceWork((id) => sent.push(id))
    work.change(1)
    work.change(2)
    expect(sent).toEqual([1, 2])
    work.change(1)
    vi.advanceTimersByTime(WORK_CHANGE_WINDOW_MS)
    expect(sent).toEqual([1, 2, 1])
    // A quiet window closes; the next change is immediate again.
    vi.advanceTimersByTime(WORK_CHANGE_WINDOW_MS)
    work.change(2)
    expect(sent).toEqual([1, 2, 1, 2])
    work.dispose()
  })

  it('stops sending once disposed', () => {
    const sent: number[] = []
    const work = coalesceWork((id) => sent.push(id))
    work.change(3)
    work.change(3)
    work.dispose()
    vi.advanceTimersByTime(WORK_CHANGE_WINDOW_MS * 2)
    expect(sent).toEqual([3])
    expect(vi.getTimerCount()).toBe(0)
  })
})
