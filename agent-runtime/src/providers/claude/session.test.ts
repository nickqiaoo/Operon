import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelMessage } from 'ai'
import type { McpServerStatus, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { createRuntimeContext } from '../../context.js'

const ctx = createRuntimeContext({ resolveBinary: () => '/mock/claude' })
import { ClaudeRuntimeSession, toolHooks } from './session.js'
import { SIDE_CHAT_BOUNDARY_PROMPT } from '../../side-chat-prompt.js'

const sdkMock = vi.hoisted(() => ({
  query: vi.fn(),
  deleteSession: vi.fn(async () => {}),
}))

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()
  return {
    ...actual,
    query: sdkMock.query,
    deleteSession: sdkMock.deleteSession,
  }
})

const resultMessage = {
  type: 'result',
  subtype: 'success',
  duration_ms: 10,
  duration_api_ms: 8,
  is_error: false,
  num_turns: 1,
  result: 'done',
  session_id: 'session-1',
  total_cost_usd: 0,
  usage: {
    input_tokens: 10,
    output_tokens: 2,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    server_tool_use: {
      web_search_requests: 0,
      web_fetch_requests: 0,
    },
    service_tier: 'standard',
  },
  modelUsage: {},
} as unknown as SDKMessage

function mockStreamingQuery(options?: {
  mcpServerStatus?: () => Promise<McpServerStatus[]>
  onUserMessage?: (message: SDKUserMessage) => void
  beforeResult?: () => Promise<void>
  echoInput?: boolean
}) {
  const initializationResult = vi.fn().mockResolvedValue({})
  const mcpServerStatus = options?.mcpServerStatus ?? vi.fn().mockResolvedValue([])
  const interrupt = vi.fn().mockResolvedValue(undefined)
  const reconnectMcpServer = vi.fn().mockResolvedValue(undefined)
  const toggleMcpServer = vi.fn().mockResolvedValue(undefined)
  const usageLimits = vi.fn()
  const contextUsage = vi.fn()
  const setModel = vi.fn<Query['setModel']>().mockResolvedValue(undefined)
  const setPermissionMode = vi.fn<Query['setPermissionMode']>().mockResolvedValue(undefined)
  const applyFlagSettings = vi.fn<Query['applyFlagSettings']>().mockResolvedValue(undefined)

  sdkMock.query.mockImplementation(({ prompt }: { prompt: string | AsyncIterable<SDKUserMessage> }) => {
    if (typeof prompt === 'string') {
      throw new Error('Expected a streaming prompt')
    }

    return {
      async *[Symbol.asyncIterator]() {
        for await (const message of prompt) {
          options?.onUserMessage?.(message)
          if (options?.echoInput) yield { ...message, isReplay: true }
          await options?.beforeResult?.()
          yield resultMessage
        }
      },
      initializationResult,
      mcpServerStatus,
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: usageLimits,
      getContextUsage: contextUsage,
      interrupt,
      reconnectMcpServer,
      toggleMcpServer,
      setModel,
      setPermissionMode,
      applyFlagSettings,
    } as unknown as Query
  })

  return {
    initializationResult,
    mcpServerStatus,
    usageLimits,
    contextUsage,
    interrupt,
    reconnectMcpServer,
    toggleMcpServer,
    setModel,
    setPermissionMode,
    applyFlagSettings,
  }
}

describe('ClaudeRuntimeSession live settings', () => {
  afterEach(() => {
    sdkMock.query.mockReset()
  })

  async function runTurn(session: ClaudeRuntimeSession) {
    for await (const _part of session.send('Hello')) {
      /* Drain the reply. */
    }
  }

  it('exposes coordination MCP and questions without native execution in a bot home', async () => {
    mockStreamingQuery()
    const session = new ClaudeRuntimeSession({ cwd: '/tmp', coordinationOnly: true }, ctx)
    await runTurn(session)
    expect(sdkMock.query.mock.calls[0][0].options).toMatchObject({
      tools: ['AskUserQuestion'],
      strictMcpConfig: true,
      allowedTools: [],
    })
    await session.close()
  })

  it('changes model, mode, effort and fast mode during a reply without replacing its query', async () => {
    let signalStarted!: () => void
    let finishReply!: () => void
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve
    })
    const finish = new Promise<void>((resolve) => {
      finishReply = resolve
    })
    const controls = mockStreamingQuery({
      onUserMessage: () => signalStarted(),
      beforeResult: () => finish,
    })
    const session = new ClaudeRuntimeSession({ cwd: '/tmp', effort: 'low' }, ctx)
    const running = runTurn(session)
    await started

    try {
      await expect(
        session.set({ model: 'claude-opus-4-6', mode: 'plan', effort: 'max', serviceTier: 'fast' }),
      ).resolves.toEqual(['model', 'mode', 'effort', 'serviceTier'])
      expect(controls.setModel).toHaveBeenCalledWith('claude-opus-4-6')
      expect(controls.setPermissionMode).toHaveBeenCalledWith('plan')
      expect(controls.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'max', fastMode: true })
      expect(session.state().currentThinkingLevel).toBe('max')
      expect(controls.interrupt).not.toHaveBeenCalled()
    } finally {
      finishReply()
      await running
    }

    await runTurn(session)
    expect(sdkMock.query).toHaveBeenCalledTimes(1)
    await session.close()
  })

  it('clears fast mode explicitly and preserves changed settings when the query restarts', async () => {
    const { applyFlagSettings } = mockStreamingQuery()
    const session = new ClaudeRuntimeSession({ cwd: '/tmp', effort: 'low', serviceTier: 'fast' }, ctx)
    await runTurn(session)

    await session.set({ effort: 'high', serviceTier: undefined })
    expect(applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'high', fastMode: false })
    await session.close('rebuild')
    await runTurn(session)

    expect(sdkMock.query).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ effort: 'high', settings: { fastMode: false } }),
      }),
    )
    await session.close()
  })

  it('uses settings selected before the first turn without starting a query early', async () => {
    const { applyFlagSettings } = mockStreamingQuery()
    const session = new ClaudeRuntimeSession({ cwd: '/tmp', effort: 'low' }, ctx)
    await expect(session.set({ effort: 'xhigh', serviceTier: 'fast' })).resolves.toEqual(['effort', 'serviceTier'])
    expect(sdkMock.query).not.toHaveBeenCalled()

    await runTurn(session)
    expect(sdkMock.query).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ effort: 'xhigh', settings: { fastMode: true } }),
      }),
    )
    expect(applyFlagSettings).not.toHaveBeenCalled()
    await session.close()
  })

  it('does not record a rejected effort update as applied', async () => {
    const { applyFlagSettings } = mockStreamingQuery()
    const session = new ClaudeRuntimeSession({ cwd: '/tmp', effort: 'low' }, ctx)
    await runTurn(session)
    applyFlagSettings.mockRejectedValueOnce(new Error('Setting rejected'))

    await expect(session.set({ effort: 'max' })).rejects.toThrow('Setting rejected')
    expect(session.state().currentThinkingLevel).toBe('low')
    await session.close()
  })
})

describe('ClaudeRuntimeSession stream completion', () => {
  afterEach(() => {
    vi.useRealTimers()
    sdkMock.query.mockReset()
  })

  it('finishes the message stream without invoking slow usage control requests', async () => {
    const { usageLimits, contextUsage } = mockStreamingQuery()

    const session = new ClaudeRuntimeSession(
      {
        cwd: '/tmp',
        model: 'claude-sonnet-4-5',
        mode: 'default',
      },
      ctx,
    )
    const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]
    const parts = []

    for await (const part of session.send('Hello')) {
      parts.push(part)
    }

    expect(parts.some((part) => part.type === 'finish')).toBe(true)
    expect(usageLimits).not.toHaveBeenCalled()
    expect(contextUsage).not.toHaveBeenCalled()

    await session.close()
  })

  it('waits for pending MCP servers before delivering the first user message', async () => {
    const receivedMessages: SDKUserMessage[] = []
    const mcpServerStatus = vi
      .fn<() => Promise<McpServerStatus[]>>()
      .mockResolvedValueOnce([{ name: 'electron-devtools', status: 'pending' }])
      .mockResolvedValueOnce([{ name: 'electron-devtools', status: 'connected' }])
    mockStreamingQuery({
      mcpServerStatus,
      onUserMessage: (message) => receivedMessages.push(message),
    })

    const session = new ClaudeRuntimeSession(
      {
        cwd: '/tmp',
        model: 'claude-sonnet-4-5',
        mode: 'default',
      },
      ctx,
    )
    const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]
    const streamPromise = (async () => {
      const parts = []
      for await (const part of session.send('Hello')) {
        parts.push(part)
      }
      return parts
    })()

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50)
    })
    expect(mcpServerStatus).toHaveBeenCalledTimes(1)
    expect(receivedMessages).toHaveLength(0)

    const parts = await streamPromise
    expect(mcpServerStatus).toHaveBeenCalledTimes(2)
    expect(receivedMessages).toHaveLength(1)
    expect(parts.some((part) => part.type === 'finish')).toBe(true)

    await session.close()
  })

  it('proceeds after the MCP readiness timeout instead of hanging the turn', async () => {
    vi.useFakeTimers()
    const receivedMessages: SDKUserMessage[] = []
    const mcpServerStatus = vi
      .fn<() => Promise<McpServerStatus[]>>()
      .mockResolvedValue([{ name: 'electron-devtools', status: 'pending' }])
    mockStreamingQuery({
      mcpServerStatus,
      onUserMessage: (message) => receivedMessages.push(message),
    })

    const session = new ClaudeRuntimeSession(
      {
        cwd: '/tmp',
        model: 'claude-sonnet-4-5',
        mode: 'default',
      },
      ctx,
    )
    const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]
    const streamPromise = (async () => {
      const parts = []
      for await (const part of session.send('Hello')) {
        parts.push(part)
      }
      return parts
    })()

    await vi.advanceTimersByTimeAsync(15_000)
    const parts = await streamPromise

    expect(receivedMessages).toHaveLength(1)
    expect(parts.some((part) => part.type === 'finish')).toBe(true)

    await session.close()
  })

  it('exposes MCP status, reconnect, and toggle through session control', async () => {
    const mcpServerStatus = vi.fn<() => Promise<McpServerStatus[]>>().mockResolvedValue([
      {
        name: 'electron-devtools',
        status: 'connected',
        config: { type: 'stdio', command: 'electron-devtools-mcp' },
        tools: [{ name: 'inspect' }, { name: 'screenshot' }],
      },
    ])
    const { reconnectMcpServer, toggleMcpServer } = mockStreamingQuery({ mcpServerStatus })
    const session = new ClaudeRuntimeSession(
      {
        cwd: '/tmp',
        model: 'claude-sonnet-4-5',
        mode: 'default',
      },
      ctx,
    )
    const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]

    for await (const _part of session.send('Hello')) {
      // Start the warm query before exercising session controls.
    }

    await expect(session.native.mcp.list()).resolves.toEqual([
      {
        name: 'electron-devtools',
        status: 'connected',
        transport: 'stdio',
        toolCount: 2,
      },
    ])
    await session.native.mcp.reconnect('electron-devtools')
    await Promise.resolve()
    expect(mcpServerStatus).toHaveBeenCalledTimes(3)

    await session.native.mcp.toggle('electron-devtools', false)
    expect(mcpServerStatus).toHaveBeenCalledTimes(3)
    await session.native.mcp.toggle('electron-devtools', true)
    await Promise.resolve()

    expect(reconnectMcpServer).toHaveBeenCalledWith('electron-devtools')
    expect(toggleMcpServer).toHaveBeenNthCalledWith(1, 'electron-devtools', false)
    expect(toggleMcpServer).toHaveBeenNthCalledWith(2, 'electron-devtools', true)
    expect(mcpServerStatus).toHaveBeenCalledTimes(4)

    await session.close()
  })

  it('waits again before the next message after reconnecting an MCP server', async () => {
    let reconnecting = false
    let reconnectStatusChecks = 0
    const receivedMessages: SDKUserMessage[] = []
    const mcpServerStatus = vi.fn<() => Promise<McpServerStatus[]>>(async () => {
      if (!reconnecting) {
        return [{ name: 'electron-devtools', status: 'connected' }]
      }
      reconnectStatusChecks += 1
      return [
        {
          name: 'electron-devtools',
          status: reconnectStatusChecks === 1 ? 'pending' : 'connected',
        },
      ]
    })
    const { reconnectMcpServer } = mockStreamingQuery({
      mcpServerStatus,
      onUserMessage: (message) => receivedMessages.push(message),
    })
    reconnectMcpServer.mockImplementation(async () => {
      reconnecting = true
    })

    const session = new ClaudeRuntimeSession(
      {
        cwd: '/tmp',
        model: 'claude-sonnet-4-5',
        mode: 'default',
      },
      ctx,
    )
    const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]

    for await (const _part of session.send('Hello')) {
      // Complete the first turn with the initially connected server.
    }
    expect(receivedMessages).toHaveLength(1)

    await session.native.mcp.reconnect('electron-devtools')
    const secondStream = (async () => {
      for await (const _part of session.send('Hello')) {
        // The message should not reach the input queue while MCP is pending.
      }
    })()

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50)
    })
    expect(receivedMessages).toHaveLength(1)

    await secondStream
    expect(reconnectStatusChecks).toBe(2)
    expect(receivedMessages).toHaveLength(2)

    await session.close()
  })
})

describe('ClaudeRuntimeSession side chat', () => {
  afterEach(() => {
    sdkMock.query.mockReset()
    sdkMock.deleteSession.mockClear()
  })

  const forkParams = {
    cwd: '/tmp',
    model: 'claude-sonnet-4-5',
    mode: 'default',
    fork: { from: 'parent-session', ephemeral: true },
  }
  const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]

  async function runTurn(session: ClaudeRuntimeSession, requestId: string) {
    for await (const _part of session.send('Hello')) {
      // Drain the turn.
    }
  }

  it('branches off the parent once and opens with the boundary marker', async () => {
    const receivedMessages: SDKUserMessage[] = []
    mockStreamingQuery({ onUserMessage: (message) => receivedMessages.push(message) })

    const session = new ClaudeRuntimeSession(forkParams, ctx)
    await runTurn(session, 'request-1')

    // The fork resumes the PARENT — the branch has no id of its own yet.
    expect(sdkMock.query).toHaveBeenCalledTimes(1)
    const firstOptions = sdkMock.query.mock.calls[0][0].options
    expect(firstOptions.resume).toBe('parent-session')
    expect(firstOptions.forkSession).toBe(true)

    // The parent's transcript comes with the fork, so the branch's first message
    // has to say where the inherited history stops.
    const firstContent = receivedMessages[0].message.content
    expect(Array.isArray(firstContent)).toBe(true)
    const firstBlock = (firstContent as Array<{ type: string; text?: string }>)[0]
    expect(firstBlock.text).toBe(SIDE_CHAT_BOUNDARY_PROMPT)

    // Second turn rides the same warm query, so no second fork and no repeat marker.
    await runTurn(session, 'request-2')
    expect(sdkMock.query).toHaveBeenCalledTimes(1)
    const secondContent = receivedMessages[1].message.content
    const secondBlock = (secondContent as Array<{ type: string; text?: string }>)[0]
    expect(secondBlock.text).not.toBe(SIDE_CHAT_BOUNDARY_PROMPT)

    await session.close()
  })

  it('resumes its own branch, not the parent, when the query is rebuilt', async () => {
    mockStreamingQuery()

    const session = new ClaudeRuntimeSession(forkParams, ctx)
    await runTurn(session, 'request-1')

    // Kill the warm query the way a dropped CLI process would.
    Object.assign(session, { messageLoopDead: true })
    await runTurn(session, 'request-2')

    expect(sdkMock.query).toHaveBeenCalledTimes(2)
    const secondOptions = sdkMock.query.mock.calls[1][0].options
    expect(secondOptions.resume).toBe('session-1')
    expect(secondOptions.forkSession).toBe(false)

    await session.close()
  })

  it('deletes the branch it forked when discarded, but keeps it across a rebuild', async () => {
    mockStreamingQuery()

    const session = new ClaudeRuntimeSession(forkParams, ctx)
    await runTurn(session, 'request-1')

    await session.close('rebuild')
    expect(sdkMock.deleteSession).not.toHaveBeenCalled()

    await session.close('discard')
    expect(sdkMock.deleteSession).toHaveBeenCalledWith('session-1', { dir: '/tmp' })
  })

  it('never deletes an ordinary session', async () => {
    mockStreamingQuery()

    const session = new ClaudeRuntimeSession(
      {
        cwd: '/tmp',
        model: 'claude-sonnet-4-5',
        mode: 'default',
      },
      ctx,
    )
    await runTurn(session, 'request-1')
    await session.close()

    expect(sdkMock.deleteSession).not.toHaveBeenCalled()
  })
})

describe('Claude writable dirs', () => {
  it('passes them to the CLI as additional directories, and nothing when there are none', async () => {
    const { buildClaudeRuntimeSettings } = await import('./config.js')
    expect(
      buildClaudeRuntimeSettings({ cwd: '/home/a/ws', writableDirs: ['/home/a'] }, ctx).additionalDirectories,
    ).toEqual(['/home/a'])
    expect(buildClaudeRuntimeSettings({ cwd: '/home/a/ws' }, ctx).additionalDirectories).toBeUndefined()
  })
})

describe('Claude native followup stream', () => {
  it('uses priority later and keeps one output stream through both SDK results', async () => {
    let release!: () => void, started!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const first = new Promise<void>((r) => {
      started = r
    })
    const inputs: SDKUserMessage[] = []
    let results = 0
    mockStreamingQuery({
      echoInput: true,
      onUserMessage: (m) => {
        inputs.push(m)
        started()
      },
      beforeResult: async () => {
        if (++results === 1) await gate
      },
    })
    const session = new ClaudeRuntimeSession({ cwd: '/workspace' }, ctx)
    const parts: import('../../types.js').RuntimeStreamPart[] = []
    const run = (async () => {
      for await (const p of session.send('first')) parts.push(p)
    })()
    await first
    expect(await session.followup('later input', { id: 'followup-1' })).toMatchObject({
      delivery: 'accepted',
      mode: 'followup',
    })
    release()
    await run
    expect(inputs).toHaveLength(2)
    expect(inputs[1].priority).toBe('later')
    expect(parts.filter((p) => p.type === 'finish')).toHaveLength(1)
    expect(parts).toContainEqual({ type: 'injected-input', id: 'followup-1', text: 'later input' })
    await expect(session.steer('idle')).rejects.toThrow('No active')
    await session.close()
  })

  it('stops with cancelQueued, keeps the CLI, and lets the next turn wait for the stopped one', async () => {
    let release!: () => void, started!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const first = new Promise<void>((r) => {
      started = r
    })
    let inputs = 0
    sdkMock.query.mockClear()
    const controls = mockStreamingQuery({
      onUserMessage: () => started(),
      beforeResult: async () => {
        if (++inputs === 1) await gate
      },
    })
    const session = new ClaudeRuntimeSession({ cwd: '/workspace' }, ctx)
    const collect = async (input: string) => {
      const parts: import('../../types.js').RuntimeStreamPart[] = []
      for await (const p of session.send(input)) parts.push(p)
      return parts
    }
    const old = collect('first')
    await first
    await session.followup('dropped')
    session.abort()
    expect(controls.interrupt).toHaveBeenCalledWith({ cancelQueued: true })
    let nextDone = false
    const next = collect('next').then((parts) => {
      nextDone = true
      return parts
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(nextDone).toBe(false)
    release()
    await old
    expect((await next).filter((p) => p.type === 'finish')).toHaveLength(1)
    expect(sdkMock.query).toHaveBeenCalledTimes(1)
    await session.close()
  })
})

it('reports each tool call before and after it runs', async () => {
  const hook = { before: vi.fn(async () => {}), after: vi.fn() }
  const hooks = toolHooks(hook)!
  const base = {
    session_id: 's',
    transcript_path: '',
    cwd: '/w',
    tool_name: 'Bash',
    tool_input: { command: 'ls' },
    tool_use_id: 't1',
  }
  const signal = new AbortController().signal
  expect(await hooks.PreToolUse![0].hooks[0]({ ...base, hook_event_name: 'PreToolUse' }, 't1', { signal })).toEqual({})
  expect(hook.before).toHaveBeenCalledWith({ id: 't1', name: 'Bash', input: { command: 'ls' } })
  await hooks.PostToolUse![0].hooks[0](
    { ...base, hook_event_name: 'PostToolUse', tool_response: { stdout: 'x' } },
    't1',
    { signal },
  )
  expect(hook.after).toHaveBeenCalledWith('t1', { stdout: 'x' })
})

describe('a steer the CLI has not read yet', () => {
  const interrupted = { ...resultMessage, subtype: 'error_during_execution' } as unknown as SDKMessage
  /** One turn that stays busy until `end`, then plays `after(steer)`. */
  async function busyTurn(after: (steer: SDKUserMessage) => SDKMessage[]) {
    let end!: () => void, started!: () => void
    const ended = new Promise<void>((r) => {
      end = r
    })
    const first = new Promise<void>((r) => {
      started = r
    })
    const cancelAsyncMessage = vi.fn(async (_uuid: string) => true)
    const sendQueuedNow = vi.fn(async (_uuid: string) => 'stopped')
    const inputs: SDKUserMessage[] = []
    sdkMock.query.mockImplementation(
      ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) =>
        ({
          async *[Symbol.asyncIterator]() {
            const reader = prompt[Symbol.asyncIterator]()
            inputs.push((await reader.next()).value)
            started()
            await ended
            inputs.push((await reader.next()).value)
            yield* after(inputs[1])
            await reader.next()
          },
          initializationResult: vi.fn().mockResolvedValue({}),
          mcpServerStatus: vi.fn().mockResolvedValue([]),
          interrupt: vi.fn().mockResolvedValue(undefined),
          cancelAsyncMessage,
          sendQueuedNow,
        }) as unknown as Query,
    )
    const session = new ClaudeRuntimeSession({ cwd: '/workspace' }, ctx)
    const parts: import('../../types.js').RuntimeStreamPart[] = []
    const run = (async () => {
      for await (const p of session.send('first')) parts.push(p)
    })()
    await first
    await session.steer('look here', { id: 'steer-1' })
    return { session, parts, run, end, cancelAsyncMessage, sendQueuedNow }
  }
  const echo = (steer: SDKUserMessage) => ({ ...steer, isReplay: true }) as unknown as SDKMessage

  it('can be withdrawn by the id it was sent with, unless the CLI already has it', async () => {
    const turn = await busyTurn(() => [resultMessage])
    turn.cancelAsyncMessage.mockResolvedValueOnce(false)
    expect(await turn.session.withdrawSteer('steer-1')).toBe(false)
    expect(await turn.session.withdrawSteer('steer-1')).toBe(true)
    expect(turn.cancelAsyncMessage.mock.calls[0][0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(await turn.session.withdrawSteer('steer-1')).toBe(false)
    expect(turn.cancelAsyncMessage).toHaveBeenCalledTimes(2)
    turn.end()
    await turn.run
    await turn.session.close()
  })

  it('is answered in the same stream when sent now, although the interrupted turn ends with its own result', async () => {
    const turn = await busyTurn((steer) => [interrupted, echo(steer), resultMessage])
    expect(await turn.session.sendSteerNow('steer-1')).toBe(true)
    expect(await turn.session.withdrawSteer('steer-1')).toBe(false)
    turn.end()
    await turn.run
    expect(turn.sendQueuedNow).toHaveBeenCalledTimes(1)
    expect(turn.parts).toContainEqual({ type: 'injected-input', id: 'steer-1', text: 'look here' })
    expect(turn.parts.filter((p) => p.type === 'finish')).toEqual([expect.objectContaining({ finishReason: 'stop' })])
    expect(await turn.session.sendSteerNow('steer-1')).toBe(false)
    await turn.session.close()
  })

  it('does not hold the stream open when the request fails', async () => {
    const turn = await busyTurn(() => [resultMessage])
    turn.sendQueuedNow.mockRejectedValueOnce(new Error('closed'))
    await expect(turn.session.sendSteerNow('steer-1')).rejects.toThrow('closed')
    turn.end()
    await turn.run
    expect(turn.parts.filter((p) => p.type === 'finish')).toHaveLength(1)
    await turn.session.close()
  })
})
