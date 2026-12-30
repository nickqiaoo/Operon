import { describe, it, expect, beforeEach, vi } from 'vitest'
import { FakeRuntimeProvider, type FakeScript } from './index.js'
import type { RuntimeStreamPart, SessionOptions } from '../../types.js'

beforeEach(() => {
  FakeRuntimeProvider.resetScripts()
})

async function collect(provider: FakeRuntimeProvider): Promise<RuntimeStreamPart[]> {
  const session = await provider.createSession({ cwd: '/tmp' })
  const parts: RuntimeStreamPart[] = []
  for await (const part of session.send('')) {
    parts.push(part)
  }
  return parts
}

describe('FakeRuntimeProvider', () => {
  it('runs the default script when none is configured', async () => {
    const parts = await collect(new FakeRuntimeProvider())
    expect(parts.some((p) => p.type === 'text-delta')).toBe(true)
    expect(parts.some((p) => p.type === 'finish')).toBe(true)
  })

  it("tells a Bot's user how the turn ended through bot_message", async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"result":{}}'))
    const speak = async (mcpServers?: SessionOptions['mcpServers']) => {
      const session = await new FakeRuntimeProvider().createSession({ cwd: '/tmp', mcpServers })
      for await (const _p of session.send('')) {
        /* drain */
      }
    }
    try {
      await speak()
      expect(fetchMock).not.toHaveBeenCalled()
      await speak({ bot_message: { type: 'http', url: 'http://127.0.0.1:1/mcp' } })
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params).toEqual({
        name: 'send_to_user',
        arguments: { text: 'Hello from fake runtime.' },
      })
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('throws when the named script is missing', async () => {
    FakeRuntimeProvider.currentScript = 'no-such-script'
    const provider = new FakeRuntimeProvider()
    const session = await provider.createSession({ cwd: '/tmp' })
    await expect(async () => {
      for await (const _p of session.send('')) {
        // drain
      }
    }).rejects.toThrow(/no-such-script/)
  })

  it('extracts the last user message text and exposes it via session.userMessage', async () => {
    let observed = ''
    const probeScript: FakeScript = async function* ({ session }) {
      observed = session.userMessage
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } as RuntimeStreamPart
    }
    FakeRuntimeProvider.scripts.set('probe', probeScript)
    FakeRuntimeProvider.currentScript = 'probe'

    const provider = new FakeRuntimeProvider()
    const session = await provider.createSession({ cwd: '/tmp' })
    for await (const _p of session.send('most recent')) {
      // drain
    }
    expect(observed).toBe('most recent')
  })

  it('increments turnIndex across stream() calls on the same session', async () => {
    const observed: number[] = []
    FakeRuntimeProvider.scripts.set('count', async function* ({ session }) {
      observed.push(session.turnIndex)
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } as RuntimeStreamPart
    })
    FakeRuntimeProvider.currentScript = 'count'

    const provider = new FakeRuntimeProvider()
    const session = await provider.createSession({ cwd: '/tmp' })
    for (let i = 0; i < 3; i += 1) {
      for await (const _p of session.send('')) {
        // drain
      }
    }
    expect(observed).toEqual([0, 1, 2])
  })

  it('abort() stops streaming and rejects pending permissions', async () => {
    let pendingResolved = false
    let pendingRejected = false
    FakeRuntimeProvider.scripts.set('blocker', async function* ({ session }) {
      const approvalId = 'a1'
      yield {
        type: 'tool-approval-request',
        approvalId,
        toolCall: {
          type: 'tool-call',
          toolCallId: approvalId,
          toolName: 'wait',
          input: {},
          providerExecuted: false,
          dynamic: false,
        },
      } as RuntimeStreamPart
      try {
        await session.waitForPermission(approvalId)
        pendingResolved = true
      } catch {
        pendingRejected = true
      }
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } as RuntimeStreamPart
    })
    FakeRuntimeProvider.currentScript = 'blocker'

    const provider = new FakeRuntimeProvider()
    const session = await provider.createSession({ cwd: '/tmp' })
    const iterator = session.send('')[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value?.type).toBe('tool-approval-request')

    session.abort()

    // Drain remaining; should terminate without yielding finish.
    let yieldedAfterAbort = 0
    while (true) {
      const r = await iterator.next()
      if (r.done) break
      yieldedAfterAbort += 1
    }
    expect(yieldedAfterAbort).toBe(0)
    expect(pendingResolved).toBe(false)
    expect(pendingRejected).toBe(true)
  })

  it('ends a turn when its signal is aborted before the script starts waiting', async () => {
    FakeRuntimeProvider.scripts.set('delayed', async function* ({ delay }) {
      yield { type: 'start' }
      await delay(30_000)
    })
    FakeRuntimeProvider.currentScript = 'delayed'

    const session = await new FakeRuntimeProvider().createSession({ cwd: '/tmp' })
    const controller = new AbortController()
    const iterator = session.send('', { signal: controller.signal })[Symbol.asyncIterator]()
    expect((await iterator.next()).value).toEqual({ type: 'start' })
    controller.abort()

    vi.useFakeTimers()
    const settled = vi.fn()
    const pending = iterator.next().then(settled)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toHaveBeenCalledWith({ done: true, value: undefined })
    } finally {
      await vi.runOnlyPendingTimersAsync()
      await pending
      vi.useRealTimers()
    }
  })

  it('resolvePermission unblocks waitForPermission with the decision', async () => {
    const decisions: unknown[] = []
    FakeRuntimeProvider.scripts.set('perm', async function* ({ session }) {
      const approvalId = 'p1'
      yield {
        type: 'tool-approval-request',
        approvalId,
        toolCall: {
          type: 'tool-call',
          toolCallId: approvalId,
          toolName: 'do',
          input: {},
          providerExecuted: false,
          dynamic: false,
        },
      } as RuntimeStreamPart
      const decision = await session.waitForPermission(approvalId)
      decisions.push(decision)
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } as RuntimeStreamPart
    })
    FakeRuntimeProvider.currentScript = 'perm'

    const provider = new FakeRuntimeProvider()
    const session = await provider.createSession({ cwd: '/tmp' })
    const iterator = session.send('')[Symbol.asyncIterator]()
    const approval = await iterator.next()
    expect(approval.value?.type).toBe('tool-approval-request')

    session.respond('p1', { type: 'allow', updatedInput: { ok: true } })

    let finished = false
    while (true) {
      const r = await iterator.next()
      if (r.done) break
      if (r.value.type === 'finish') finished = true
    }
    expect(finished).toBe(true)
    expect(decisions).toEqual([{ type: 'allow', updatedInput: { ok: true } }])
  })
})
