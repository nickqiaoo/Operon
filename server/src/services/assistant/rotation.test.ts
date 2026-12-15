import { describe, expect, it } from 'vitest'
import { lastBoundary, rotationDue } from './rotation.js'

const at = (day: number, h: number, m = 0) => new Date(2026, 9, day, h, m).getTime()
describe('rotation timing', () => {
  it('turns over at the first moment after 04:00', () => {
    expect(lastBoundary(at(8, 10))).toBe(at(8, 4))
    expect(lastBoundary(at(8, 3))).toBe(at(7, 4))
  })
  it('is due for a session from before the latest boundary only', () => {
    expect(rotationDue(at(7, 22), at(8, 9))).toBe(true)
    expect(rotationDue(at(8, 5), at(8, 23))).toBe(false)
    // Still the same "day" until 04:00: no rotation at midnight.
    expect(rotationDue(at(7, 22), at(8, 2))).toBe(false)
    expect(rotationDue(undefined, at(8, 9))).toBe(false)
  })
})
