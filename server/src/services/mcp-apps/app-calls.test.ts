import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppCallFrame } from '../../../../shared/mcp-apps.js'
import {
  APP_CALL_CANCELLED,
  APP_CALL_NO_WINDOW,
  APP_CALL_TIMED_OUT,
  answerAppCall,
  claimAppCall,
  pendingAppCalls,
  requestAppCall,
  resetAppCallsForTests,
  subscribeAppCalls,
} from './app-calls.js'

beforeEach(() => {
  resetAppCallsForTests()
})

afterEach(() => {
  resetAppCallsForTests()
  vi.useRealTimers()
})

describe('server app-calls broker', () => {
  it('returns APP_CALL_NO_WINDOW immediately when no subscriber is connected', async () => {
    const outcome = await requestAppCall({
      chatId: 1,
      pluginId: 'canvas-workflow',
      name: 'canvas_snapshot',
      arguments: {},
    })
    expect(outcome).toEqual({ ok: false, error: APP_CALL_NO_WINDOW })
  })

  it('delivers calls to subscribers, resolves on first answer, and ignores duplicate answers', async () => {
    const frames: AppCallFrame[] = []
    subscribeAppCalls((frame) => frames.push(frame))

    const promise = requestAppCall({
      chatId: 42,
      pluginId: 'canvas-workflow',
      name: 'canvas_snapshot',
      arguments: { workflowId: 3 },
    })

    expect(frames).toHaveLength(1)
    expect(frames[0].type).toBe('call')
    const call = frames[0].type === 'call' ? frames[0].call : undefined
    expect(call).toMatchObject({
      chatId: 42,
      pluginId: 'canvas-workflow',
      name: 'canvas_snapshot',
      arguments: { workflowId: 3 },
    })
    expect(pendingAppCalls()).toHaveLength(1)

    expect(answerAppCall(call!.id, { ok: true, data: { workflowId: 3 } })).toBe(true)
    await expect(promise).resolves.toEqual({ ok: true, data: { workflowId: 3 } })
    expect(pendingAppCalls()).toEqual([])
    expect(answerAppCall(call!.id, { ok: false, error: 'late' })).toBe(false)
  })

  it('lets one window take a call, so an edit is made once', async () => {
    subscribeAppCalls(() => {})
    subscribeAppCalls(() => {})
    const promise = requestAppCall({ chatId: 1, pluginId: 'canvas-workflow', name: 'canvas_edit', arguments: {} })
    const { id } = pendingAppCalls()[0]
    expect(claimAppCall(id)).toBe(true)
    expect(claimAppCall(id)).toBe(false)
    answerAppCall(id, { ok: true, data: {} })
    await promise
    expect(claimAppCall(id)).toBe(false)
  })

  it('resolves with APP_CALL_TIMED_OUT when timeout elapses', async () => {
    vi.useFakeTimers()
    subscribeAppCalls(() => {})

    const promise = requestAppCall(
      { chatId: 1, pluginId: 'canvas-workflow', name: 'canvas_snapshot', arguments: {} },
      undefined,
      250,
    )
    await vi.advanceTimersByTimeAsync(250)
    await expect(promise).resolves.toEqual({ ok: false, error: APP_CALL_TIMED_OUT })
    expect(pendingAppCalls()).toEqual([])
  })

  it('resolves with APP_CALL_CANCELLED and clears pending when aborted', async () => {
    subscribeAppCalls(() => {})
    const controller = new AbortController()
    const promise = requestAppCall(
      { chatId: 1, pluginId: 'canvas-workflow', name: 'canvas_snapshot', arguments: {} },
      controller.signal,
    )
    expect(pendingAppCalls()).toHaveLength(1)
    controller.abort()
    await expect(promise).resolves.toEqual({ ok: false, error: APP_CALL_CANCELLED })
    expect(pendingAppCalls()).toEqual([])
  })
})
