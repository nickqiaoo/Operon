import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  findAppCallTarget,
  handleAppCall,
  outcomeFromToolResult,
  registerAppCallTarget,
  resetAppCallTargetsForTests,
  waitForAppCallTarget,
  type AppCallHandler,
} from './app-calls'

const api = vi.hoisted(() => ({ claim: vi.fn(), answer: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/mcp-app-queries', async (original) => ({
  ...(await original<typeof import('@/lib/mcp-app-queries')>()),
  appCatalog: () => ({
    queryKey: ['catalog'],
    queryFn: async () => [{ id: 'plugin-canvas:canvas', pluginId: 'canvas-workflow', entrypoints: [] }],
  }),
  claimAppCall: api.claim,
  answerAppCall: api.answer,
}))

beforeEach(() => {
  resetAppCallTargetsForTests()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('handleAppCall', () => {
  it('makes an edit only in the window that took the call', async () => {
    const edit = vi.fn<AppCallHandler>(async () => ({ ok: true, data: {} }))
    registerAppCallTarget({ chatId: 7, appId: 'plugin-canvas:canvas' }, edit)
    const call = { id: 'c1', chatId: 7, pluginId: 'canvas-workflow', name: 'canvas_edit', arguments: {} }

    api.claim.mockRejectedValueOnce(new Error('Another window has this call'))
    await handleAppCall(call)
    expect(edit).not.toHaveBeenCalled()
    expect(api.answer).not.toHaveBeenCalled()

    api.claim.mockResolvedValueOnce({ ok: true })
    await handleAppCall(call)
    expect(edit).toHaveBeenCalledOnce()
    expect(api.answer).toHaveBeenCalledWith('c1', { ok: true, data: {} })
  })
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
