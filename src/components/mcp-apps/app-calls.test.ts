import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  findAppCallTarget,
  outcomeFromToolResult,
  registerAppCallTarget,
  resetAppCallTargetsForTests,
  waitForAppCallTarget,
  type AppCallHandler,
} from './app-calls'

beforeEach(() => {
  resetAppCallTargetsForTests()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('app-calls registry', () => {
  it('registers and finds handlers and ignores stale unregister callbacks', () => {
    const key = { chatId: 7, appId: 'plugin-canvas:canvas' }
    const first: AppCallHandler = async () => ({ ok: true, data: { n: 1 } })
    const second: AppCallHandler = async () => ({ ok: true, data: { n: 2 } })

    const offFirst = registerAppCallTarget(key, first)
    expect(findAppCallTarget(key)).toBe(first)

    const offSecond = registerAppCallTarget(key, second)
    expect(findAppCallTarget(key)).toBe(second)

    offFirst()
    expect(findAppCallTarget(key)).toBe(second)

    offSecond()
    expect(findAppCallTarget(key)).toBeUndefined()
  })

  it('resolves waitForAppCallTarget when registered later and returns undefined on timeout', async () => {
    vi.useFakeTimers()
    const key = { chatId: 9, appId: 'plugin-canvas:canvas' }
    const handler: AppCallHandler = async () => ({ ok: true, data: {} })

    const pending = waitForAppCallTarget(key, 500)
    registerAppCallTarget(key, handler)
    await expect(pending).resolves.toBe(handler)

    resetAppCallTargetsForTests()
    const timedOut = waitForAppCallTarget(key, 500)
    await vi.advanceTimersByTimeAsync(500)
    await expect(timedOut).resolves.toBeUndefined()
  })

  it('converts CallToolResult to AppCallOutcome', () => {
    expect(outcomeFromToolResult({ isError: true, content: [{ type: 'text', text: 'Boom' }] })).toEqual({
      ok: false,
      error: 'Boom',
    })
    expect(outcomeFromToolResult({ isError: true, content: [] })).toEqual({
      ok: false,
      error: 'The app could not complete this request.',
    })
    expect(outcomeFromToolResult({ content: [], structuredContent: { ok: 1 } })).toEqual({
      ok: true,
      data: { ok: 1 },
    })
    expect(outcomeFromToolResult({ content: [] })).toEqual({
      ok: true,
      data: {},
    })
  })
})
