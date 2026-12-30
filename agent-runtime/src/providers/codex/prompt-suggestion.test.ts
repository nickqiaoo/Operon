import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRuntimeContext } from '../../context.js'
import { isNearUsageLimit, parsePromptSuggestion, PROMPT_SUGGESTION_SOURCE } from './prompt-suggestion.js'
import { AppServerClient } from './sdk/app-server-client.js'
import type { AccountRateLimitsReadResult } from './sdk/protocol/messages.js'
import { SessionImpl } from './sdk/session.js'
import { CodexRuntimeSession } from './session.js'

const limits = (primary: number, secondary: number) =>
  ({
    rateLimits: { primary: { usedPercent: primary }, secondary: { usedPercent: secondary } },
  }) as AccountRateLimitsReadResult

describe('parsePromptSuggestion', () => {
  it('keeps a message the user could send, without quotes around it', () => {
    expect(parsePromptSuggestion(' 再加个 flush 方法\n')).toBe('再加个 flush 方法')
    expect(parsePromptSuggestion('"run the tests"')).toBe('run the tests')
  })

  it('drops no-suggestion answers and anything that is not a short message', () => {
    for (const text of [null, '', 'NONE', 'none.', '""', 'first line\nsecond line', 'x'.repeat(201)]) {
      expect(parsePromptSuggestion(text)).toBeNull()
    }
  })
})

describe('isNearUsageLimit', () => {
  it('looks at both plan windows, and lets unknown limits through', () => {
    expect(isNearUsageLimit(limits(79, 10))).toBe(false)
    expect(isNearUsageLimit(limits(80, 10))).toBe(true)
    expect(isNearUsageLimit(limits(10, 95))).toBe(true)
    expect(isNearUsageLimit(null)).toBe(false)
  })
})

describe('CodexRuntimeSession.suggestPrompt', () => {
  const sessions: CodexRuntimeSession[] = []
  afterEach(() => Promise.all(sessions.splice(0).map((session) => session.close())))

  function fixture(options: { mode?: string; fork?: { from: string }; used?: number } = {}) {
    const session = new CodexRuntimeSession(
      { cwd: '/tmp', mode: options.mode, fork: options.fork },
      createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
    )
    sessions.push(session)
    const sampleThread = vi.fn(async (_params: object, _signal: AbortSignal) => ({
      sourceTurnId: 'turn-1',
      text: 'run the tests' as string | null,
    }))
    const client = {
      sampleThread,
      readRateLimits: async () => limits(options.used ?? 0, 0),
      interruptTurn: async () => {},
    } as unknown as AppServerClient
    const turn = new SessionImpl(client, 'thread-1')
    turn._setTurnId('turn-1')
    turn._setInactive()
    Object.assign(session, { client, codexSession: turn })
    return { session, turn, sampleThread }
  }

  it('samples the finished turn, labelled as ours', async () => {
    const { session, sampleThread } = fixture()
    expect(await session.suggestPrompt()).toBe('run the tests')
    expect(sampleThread.mock.calls[0][0]).toMatchObject({
      threadId: 'thread-1',
      expectedTurnId: 'turn-1',
      threadSource: PROMPT_SUGGESTION_SOURCE,
    })
  })

  it('sends nothing in Plan mode, a side chat, near a usage limit, or while a turn runs', async () => {
    const running = fixture()
    running.turn._setTurnId('turn-2')
    for (const { session, sampleThread } of [
      fixture({ mode: 'plan' }),
      fixture({ fork: { from: 'parent' } }),
      fixture({ used: 80 }),
      running,
    ]) {
      expect(await session.suggestPrompt()).toBeNull()
      expect(sampleThread).not.toHaveBeenCalled()
    }
  })

  it('offers nothing when Codex refuses or the caller no longer wants it', async () => {
    const refused = fixture()
    refused.sampleThread.mockRejectedValueOnce(new Error('method not found'))
    expect(await refused.session.suggestPrompt()).toBeNull()

    const { session, sampleThread } = fixture()
    const controller = new AbortController()
    sampleThread.mockImplementationOnce(async () => {
      controller.abort()
      return { sourceTurnId: 'turn-1', text: 'too late' }
    })
    expect(await session.suggestPrompt(controller.signal)).toBeNull()
  })

  it('is cancelled by closing the session', async () => {
    const { session, sampleThread } = fixture()
    let signal: AbortSignal | undefined
    sampleThread.mockImplementationOnce(
      (_params, ended) =>
        new Promise((_resolve, reject) => {
          signal = ended
          ended.addEventListener('abort', () => reject(new Error('sample canceled')))
        }),
    )
    const suggestion = session.suggestPrompt()
    await vi.waitFor(() => expect(signal).toBeDefined())
    await session.close()
    expect(await suggestion).toBeNull()
  })
})

describe('AppServerClient.sampleThread', () => {
  const params = { threadId: 'thread-1', expectedTurnId: 'turn-1', prompt: 'p' }
  interface Wire {
    initialized: boolean
    sendRequest(method: string, params?: unknown, timeoutMs?: number, id?: string): Promise<unknown>
  }

  it('cancels the request it sent, by its id', async () => {
    const client = new AppServerClient({})
    const wire = client as unknown as Wire
    wire.initialized = true
    let fail = (_error: Error) => {}
    const rpc = vi.spyOn(wire, 'sendRequest').mockImplementation((method) =>
      method === 'thread/sample'
        ? new Promise((_resolve, reject) => {
            fail = reject
          })
        : Promise.resolve({}),
    )
    const controller = new AbortController()
    const sample = client.sampleThread(params, controller.signal)
    controller.abort()
    const id = rpc.mock.calls[0][3]
    expect(id).toEqual(expect.any(String))
    expect(rpc).toHaveBeenLastCalledWith('thread/sample/cancel', { requestId: id }, expect.any(Number))
    fail(new Error('sample canceled'))
    await expect(sample).rejects.toThrow('sample canceled')
  })

  it('never starts a stopped app-server', async () => {
    const client = new AppServerClient({})
    const rpc = vi.spyOn(client as unknown as Wire, 'sendRequest')
    await expect(client.sampleThread(params, new AbortController().signal)).rejects.toThrow()
    expect(rpc).not.toHaveBeenCalled()
  })
})
