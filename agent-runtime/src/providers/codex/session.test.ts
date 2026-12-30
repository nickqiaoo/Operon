import { describe, expect, it, vi } from 'vitest'
import { nativeApprovalDecision } from './approval-response.js'
import { codexCommandApproval, codexFileChangeApproval } from './approval-options.js'
import { resolveCodexModeConfig, resolveCodexModeId, toSandboxPolicy } from './config.js'
import { withLocalMcpNoProxy } from './local-mcp-env.js'
import { buildThinkingLevelsFromModelInfo, mapModelInfoToDescriptor } from './model-info.js'
import { buildConfigOverrides } from './sdk/converters/settings-merger.js'
import type { ModelInfo } from './sdk/protocol/messages.js'
import { CodexRuntimeSession, disabledMcpConfig } from './session.js'
import { SessionImpl } from './sdk/session.js'
import type { AppServerClient } from './sdk/app-server-client.js'
import { createRuntimeContext } from '../../context.js'
import type { RuntimeStreamPart } from '../../types.js'

const createModelInfo = (overrides: Partial<ModelInfo> = {}): ModelInfo => ({
  id: 'gpt-5.4',
  model: 'gpt-5.4',
  displayName: 'GPT-5.4',
  description: 'Balanced Codex model',
  supportedReasoningEfforts: [
    { reasoningEffort: 'low', description: 'Low reasoning' },
    { reasoningEffort: 'medium', description: 'Medium reasoning' },
    { reasoningEffort: 'high', description: 'High reasoning' },
    { reasoningEffort: 'xhigh', description: 'Extra high reasoning' },
  ],
  defaultReasoningEffort: 'high',
  isDefault: true,
  ...overrides,
})

describe('Codex model info mapping', () => {
  it('uses app-server reasoning efforts as model capabilities', () => {
    const descriptor = mapModelInfoToDescriptor(createModelInfo())

    expect(descriptor.supportedEffortLevels).toEqual(['low', 'medium', 'high', 'xhigh'])
  })

  it('builds provider thinking options from app-server model info', () => {
    const levels = buildThinkingLevelsFromModelInfo([
      createModelInfo({
        supportedReasoningEfforts: [
          { reasoningEffort: 'low', description: 'Low reasoning' },
          { reasoningEffort: 'high', description: 'High reasoning' },
        ],
      }),
      createModelInfo({
        id: 'gpt-5.4-codex',
        supportedReasoningEfforts: [
          { reasoningEffort: 'high', description: 'High reasoning' },
          { reasoningEffort: 'xhigh', description: 'Extra high reasoning' },
        ],
      }),
    ])

    expect(levels).toEqual([
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'Extra High' },
    ])
  })
})

it('reports a new thread before the first turn starts, even if the turn never streams', async () => {
  const ctx = createRuntimeContext({ resolveBinary: () => '/mock/codex' })
  ctx.shared('codex:accounts', () => ({ generation: 0, enterTurn: async () => () => {} }))
  const session = new CodexRuntimeSession({ cwd: '/tmp' }, ctx)
  const opened = vi.fn()
  const unsubscribe = session.onSessionId(opened)
  const startTurn = vi.fn(async () => {
    throw Error('interrupted')
  })
  Object.assign(session, {
    client: {
      startThread: async () => ({ thread: { id: 'native-thread' } }),
      retainThread: vi.fn(),
      onNotification: () => () => {},
      startTurn,
    },
  })
  await expect(session.send('hello')[Symbol.asyncIterator]().next()).rejects.toThrow('interrupted')
  expect(opened).toHaveBeenCalledWith('native-thread')
  expect(opened.mock.invocationCallOrder[0]).toBeLessThan(startTurn.mock.invocationCallOrder[0]!)
  unsubscribe()
})

describe('Codex permission modes', () => {
  it('uses the new request approval mode id as the default fallback', () => {
    expect(resolveCodexModeId()).toBe('requestApproval')
    expect(resolveCodexModeId('unknown')).toBe('requestApproval')
  })

  it('maps approve-for-me to app-server auto review over the workspace profile', () => {
    expect(resolveCodexModeConfig('approveForMe')).toEqual({
      approvalMode: 'on-request',
      sandboxMode: 'workspace-write',
      approvalsReviewer: 'auto_review',
      defaultPermissions: ':workspace',
    })
  })

  it('maps full access to the app-server danger profile without bypassing approvals', () => {
    expect(resolveCodexModeConfig('fullAccess')).toEqual({
      approvalMode: 'on-request',
      sandboxMode: 'danger-full-access',
      approvalsReviewer: 'user',
      defaultPermissions: ':danger-full-access',
    })
  })

  it('plans read-only, then implements with the selected permissions and effort', async () => {
    const ctx = createRuntimeContext({ resolveBinary: () => '/mock/codex' })
    ctx.shared('codex:accounts', () => ({ generation: 0, enterTurn: async () => () => {} }))
    const session = new CodexRuntimeSession({ cwd: '/tmp', mode: 'approveForMe', effort: 'high' }, ctx)
    const startTurn = vi.fn(async () => {
      throw Error('captured turn')
    })
    const thread = async () => ({ thread: { id: 't' } })
    Object.assign(session, {
      client: {
        startThread: thread,
        resumeThread: thread,
        retainThread: vi.fn(),
        onNotification: () => () => {},
        startTurn,
      },
    })
    for (const planMode of [true, false]) {
      const stream = session.send('Draft', { planMode })
      await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow('captured turn')
      expect(startTurn).toHaveBeenLastCalledWith(
        expect.objectContaining({
          approvalsReviewer: 'auto_review',
          collaborationMode: expect.objectContaining({
            mode: planMode ? 'plan' : 'default',
            settings: expect.objectContaining({ reasoning_effort: 'high' }),
          }),
          sandboxPolicy: { type: planMode ? 'readOnly' : 'workspaceWrite' },
        }),
      )
      expect(session.state().currentModeId).toBe('approveForMe')
    }
  })

  it('maps plan mode to read-only permissions', () => {
    expect(resolveCodexModeConfig('plan')).toEqual({
      approvalMode: 'on-request',
      sandboxMode: 'read-only',
      approvalsReviewer: 'user',
      defaultPermissions: ':read-only',
    })
  })
})

describe('Codex mid-turn switch', () => {
  const liveSession = (status: 'applied' | 'targetUnavailable' = 'applied') => {
    const updateTurnSettings = vi.fn(async () => ({ status }))
    const session = new CodexRuntimeSession(
      { cwd: '/tmp' },
      createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
    )
    const turn = new SessionImpl({ updateTurnSettings } as unknown as AppServerClient, 'thread-1')
    turn._setTurnId('turn-1')
    ;(session as unknown as { codexSession: SessionImpl }).codexSession = turn
    return { session, turn, updateTurnSettings }
  }

  it('hands the running turn the new mode reviewer', async () => {
    const { session, updateTurnSettings } = liveSession()
    expect(await session.set({ mode: 'approveForMe' })).toEqual(['mode'])
    expect(updateTurnSettings).toHaveBeenCalledWith({
      threadId: 'thread-1',
      turnId: 'turn-1',
      approvalsReviewer: 'auto_review',
    })
    expect(session.state().currentModeId).toBe('approveForMe')
  })

  it('sends model, effort and fast-mode off along with it', async () => {
    const { session, updateTurnSettings } = liveSession()
    await session.set({ model: 'gpt-5.4', effort: 'xhigh', serviceTier: undefined })
    expect(updateTurnSettings).toHaveBeenCalledWith({
      threadId: 'thread-1',
      turnId: 'turn-1',
      model: 'gpt-5.4',
      effort: 'xhigh',
      serviceTier: null,
    })
  })

  it.each(['max', 'ultra'])('sends the level as the model lists it: %s', async (effort) => {
    const { session, updateTurnSettings } = liveSession()
    await session.set({ effort })
    expect(updateTurnSettings).toHaveBeenCalledWith({ threadId: 'thread-1', turnId: 'turn-1', effort })
    const settings = (session as unknown as { buildSettings(): { reasoningEffort?: string } }).buildSettings()
    expect(settings.reasoningEffort).toBe(effort)
  })

  it('leaves the effort to the model when none is picked', () => {
    const { session } = liveSession()
    const settings = (session as unknown as { buildSettings(): { reasoningEffort?: string } }).buildSettings()
    expect(settings.reasoningEffort).toBeUndefined()
  })

  it('only stores the switch between turns, and survives Codex refusing it', async () => {
    const idle = liveSession()
    idle.turn._setInactive()
    await idle.session.set({ mode: 'fullAccess' })
    expect(idle.updateTurnSettings).not.toHaveBeenCalled()

    const { session, updateTurnSettings } = liveSession()
    updateTurnSettings.mockRejectedValueOnce(new Error('method not found'))
    expect(await session.set({ mode: 'approveForMe' })).toEqual(['mode'])
    expect(session.state().currentModeId).toBe('approveForMe')
  })
})

describe('Codex app-server config overrides', () => {
  it('passes default permissions through the app-server config key', () => {
    expect(buildConfigOverrides({ defaultPermissions: ':workspace' })).toEqual({
      default_permissions: ':workspace',
    })
  })

  it('lets the selected mode override raw default_permissions config', () => {
    expect(
      buildConfigOverrides({
        defaultPermissions: ':danger-full-access',
        configOverrides: { default_permissions: ':workspace' },
      }),
    ).toEqual({
      default_permissions: ':danger-full-access',
    })
  })
})

it('limits a coordination session even when the worker uses full access', () => {
  const session = new CodexRuntimeSession(
    { cwd: '/tmp', coordinationOnly: true, mode: 'fullAccess' },
    createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
  )
  const settings = (
    session as unknown as { buildSettings(): Parameters<typeof buildConfigOverrides>[0] }
  ).buildSettings()
  expect(settings.sandboxMode).toBe('read-only')
  expect(buildConfigOverrides(settings)).toMatchObject({
    default_permissions: ':read-only',
    'features.shell_tool': false,
    'features.unified_exec': false,
    web_search: 'disabled',
  })
})

describe('Codex writable dirs', () => {
  // Measured with codex-cli 0.162.1 under the `:workspace` permission profile: a write outside
  // cwd is refused ("operation not permitted") without these, and goes through with them.
  it('hands them to the thread as sandbox writable roots and to each turn in its policy', () => {
    const session = new CodexRuntimeSession(
      { cwd: '/home/a/ws', writableDirs: ['/home/a'] },
      createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
    )
    const settings = (
      session as unknown as { buildSettings(): Parameters<typeof buildConfigOverrides>[0] }
    ).buildSettings()
    expect(buildConfigOverrides(settings)).toMatchObject({ 'sandbox_workspace_write.writable_roots': ['/home/a'] })
    expect(toSandboxPolicy('workspace-write', ['/home/a'])).toEqual({
      type: 'workspaceWrite',
      writableRoots: ['/home/a'],
    })
  })

  it('leaves the policy as it was without any', () => {
    expect(toSandboxPolicy('workspace-write')).toEqual({ type: 'workspaceWrite' })
    expect(toSandboxPolicy('read-only', ['/home/a'])).toEqual({ type: 'readOnly' })
  })
})

describe('Codex disabled MCP servers', () => {
  it('switches off a server the user config defines, as a flat app-server key', () => {
    const overrides = disabledMcpConfig(['node_repl'], { node_repl: { command: '/x' }, playwright: {} })
    expect(overrides).toEqual({ mcp_servers: { node_repl: { enabled: false } } })
    expect(buildConfigOverrides({ configOverrides: overrides })).toEqual({ 'mcp_servers.node_repl.enabled': false })
  })

  it('leaves out a name the config does not define (a bare `enabled` is an invalid entry)', () => {
    expect(disabledMcpConfig(['node_repl'], { playwright: {} })).toBeUndefined()
    expect(disabledMcpConfig(['node_repl', 'playwright'], { playwright: {} })).toEqual({
      mcp_servers: { playwright: { enabled: false } },
    })
  })
})

describe('Codex approved MCP servers', () => {
  // Measured with codex-cli 0.162.1: `approve` is accepted (`auto | prompt | writes | approve`).
  it('marks only the named servers to run their tools without an approval step', () => {
    const session = new CodexRuntimeSession(
      {
        cwd: '/tmp',
        mcpServers: { assistant_heartbeat: { type: 'http', url: 'http://127.0.0.1/a' }, playwright: { command: '/x' } },
        codex: { approvedMcpServers: ['assistant_heartbeat'] },
      },
      createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
    )
    const settings = (
      session as unknown as { buildSettings(): Parameters<typeof buildConfigOverrides>[0] }
    ).buildSettings()
    const keys = buildConfigOverrides(settings) ?? {}
    expect(keys['mcp_servers.assistant_heartbeat.default_tools_approval_mode']).toBe('approve')
    // Dotted keys are flat here — check the key list, not a property path.
    expect(Object.keys(keys)).not.toContain('mcp_servers.playwright.default_tools_approval_mode')
  })
})

describe('Codex MCP status', () => {
  function fixture(resume?: string) {
    const session = new CodexRuntimeSession(
      {
        cwd: '/tmp',
        resume,
        mcpServers: { browser: { type: 'http', url: 'http://localhost/mcp' } },
      },
      createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
    )
    const internals = session as unknown as {
      getClient(): AppServerClient
      resolveThreadId(
        client: AppServerClient,
        settings: { resume?: string },
        instructions: undefined,
        mode: string,
      ): Promise<string>
    }
    const client = internals.getClient()
    const wire = client as unknown as {
      initialized: boolean
      sendRequest(method: string, params: unknown): Promise<unknown>
      handleNotification(event: { method: string; params: Record<string, unknown> }): void
    }
    const emit = (threadId: string, name: string, status: string, extra = {}) =>
      wire.handleNotification({
        method: 'mcpServer/startupStatus/updated',
        params: { threadId, name, status, ...extra },
      })
    const attach = () => internals.resolveThreadId(client, { resume }, undefined, 'persistent')
    return { session, client, wire, emit, attach }
  }

  it('reads push updates across panel reads, including notifications before thread/start returns', async () => {
    const { session, client, wire, emit, attach } = fixture()
    wire.initialized = true
    const rpc = vi.spyOn(wire, 'sendRequest').mockImplementation(async (method) => {
      if (method === 'thread/start') {
        emit('elsewhere', 'foreign', 'ready')
        emit('thread-1', 'browser', 'starting')
        return { thread: { id: 'thread-1' } }
      }
      return {}
    })
    try {
      expect(await session.native.mcp.list()).toEqual([])
      await attach()
      expect(await session.native.mcp.list()).toEqual([{ name: 'browser', status: 'pending', transport: 'http' }])
      emit('thread-1', 'browser', 'ready')
      emit('thread-1', 'private', 'failed', { error: 'Sign in', failureReason: 'reauthenticationRequired' })
      emit('elsewhere', 'browser', 'failed')
      const expected = [
        { name: 'browser', status: 'connected', transport: 'http' },
        { name: 'private', status: 'needs-auth', error: 'Sign in' },
      ]
      expect(await session.native.mcp.list()).toEqual(expected)
      expect(await session.native.mcp.list()).toEqual(expected)
      expect(rpc.mock.calls.map(([method]) => method)).toEqual(['thread/start'])
      await session.close()
      expect(rpc).toHaveBeenLastCalledWith('thread/unsubscribe', { threadId: 'thread-1' }, expect.any(Number))
      expect(await session.native.mcp.list()).toEqual([])
    } finally {
      await session.close()
      rpc.mockRestore()
      client.dispose()
    }
  })

  it('opens a warm resume with no reported state and only unsubscribes the last owner', async () => {
    const a = fixture('thread-1')
    const b = fixture('thread-1')
    expect(b.client).toBe(a.client)
    a.wire.initialized = true
    const rpc = vi.spyOn(a.wire, 'sendRequest').mockResolvedValue({ thread: { id: 'thread-1' } })
    try {
      await a.attach()
      await b.attach()
      expect(await b.session.native.mcp.list()).toEqual([])
      await a.session.close()
      expect(rpc.mock.calls.map(([method]) => method)).toEqual(['thread/resume', 'thread/resume'])
      b.emit('thread-1', 'stdio-probe', 'ready')
      expect(await b.session.native.mcp.list()).toEqual([{ name: 'stdio-probe', status: 'connected' }])
      await b.session.close()
      expect(rpc.mock.calls.map(([method]) => method)).toEqual(['thread/resume', 'thread/resume', 'thread/unsubscribe'])
    } finally {
      await a.session.close()
      await b.session.close()
      rpc.mockRestore()
    }
  })

  it('requests tools only for the selected server on an attached thread', async () => {
    const { session, client, wire, attach } = fixture('thread-1')
    wire.initialized = true
    const rpc = vi.spyOn(wire, 'sendRequest').mockResolvedValue({ thread: { id: 'thread-1' } })
    try {
      await expect(session.native.mcp.listTools?.('browser')).rejects.toThrow('No active Codex thread')
      await attach()
      rpc.mockResolvedValueOnce({
        data: [
          {
            name: 'browser',
            tools: { open: { name: 'open', description: 'Open a page', inputSchema: {} } },
          },
        ],
      })
      await expect(session.native.mcp.listTools?.('browser')).resolves.toEqual([
        { name: 'open', description: 'Open a page' },
      ])
      expect(rpc.mock.lastCall?.slice(0, 2)).toEqual([
        'mcpServerStatus/list',
        {
          threadId: 'thread-1',
          serverName: 'browser',
          detail: 'toolsAndAuthOnly',
        },
      ])
      rpc.mockResolvedValueOnce({ data: [{ name: 'browser', tools: {}, toolsError: 'Catalog unavailable' }] })
      await expect(session.native.mcp.listTools?.('browser')).rejects.toThrow('Catalog unavailable')
    } finally {
      await session.close()
      rpc.mockRestore()
      client.dispose()
    }
  })
})

describe('codex approval options', () => {
  const command = {
    threadId: 't',
    turnId: 'u',
    itemId: 'i',
    cwd: '/w',
    command: "/bin/zsh -lc 'curl -sI https://example.com'",
    commandActions: [{ type: 'unknown', command: 'curl -sI https://example.com' }],
  }

  it('offers the classic set when the server lists no decisions', () => {
    const choices = codexCommandApproval(command)
    expect(choices.options.map((option) => option.id)).toEqual(['accept', 'acceptForSession', 'decline'])
    expect(choices.options[1]).toMatchObject({ scope: 'session', rule: 'curl -sI https://example.com' })
    expect(nativeApprovalDecision(choices, { type: 'allow' })).toBe('accept')
    expect(nativeApprovalDecision(choices, { type: 'allow-always' })).toBe('acceptForSession')
    expect(nativeApprovalDecision(choices, { type: 'deny' })).toBe('decline')
  })

  it('follows availableDecisions: an execpolicy amendment, no acceptForSession (seen on 0.177)', () => {
    const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['curl', '-sI'] } }
    const choices = codexCommandApproval({
      ...command,
      proposedExecpolicyAmendment: ['curl', '-sI'],
      availableDecisions: ['accept', amendment, 'cancel'],
    })
    expect(choices.options).toEqual([
      { id: 'accept', tone: 'allow', scope: 'once' },
      { id: 'execpolicy', tone: 'allow', scope: 'user', rule: 'curl -sI *', savedTo: '~/.codex/rules/default.rules' },
      { id: 'decline', tone: 'reject' },
    ])
    expect(nativeApprovalDecision(choices, { type: 'allow', optionId: 'execpolicy' })).toEqual(amendment)
    // An old caller's "always" lands on what the agent offers, not on acceptForSession.
    expect(nativeApprovalDecision(choices, { type: 'allow-always' })).toEqual(amendment)
    expect(nativeApprovalDecision(choices, { type: 'deny' })).toBe('decline')
  })

  it('ignores an allow option id on a deny', () => {
    const choices = codexCommandApproval(command)
    expect(nativeApprovalDecision(choices, { type: 'deny', optionId: 'accept' })).toBe('decline')
  })

  it('maps file-change answers', () => {
    const choices = codexFileChangeApproval({ threadId: 't', turnId: 'u', itemId: 'i' })
    expect(nativeApprovalDecision(choices, { type: 'allow' })).toBe('accept')
    expect(nativeApprovalDecision(choices, { type: 'allow', optionId: 'acceptForSession' })).toBe('acceptForSession')
    expect(nativeApprovalDecision(choices, { type: 'deny' })).toBe('decline')
  })
})

describe('withLocalMcpNoProxy', () => {
  it('adds localhost bypasses without dropping existing no-proxy hosts', () => {
    expect(
      withLocalMcpNoProxy({
        HTTP_PROXY: 'http://127.0.0.1:7890',
        NO_PROXY: 'example.com, 10.0.0.0/8',
        no_proxy: 'internal.local',
      }),
    ).toEqual({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'example.com,10.0.0.0/8,127.0.0.1,localhost,::1',
      no_proxy: 'internal.local,127.0.0.1,localhost,::1',
    })
  })

  it('sets both uppercase and lowercase no-proxy variables when absent', () => {
    expect(withLocalMcpNoProxy({})).toEqual({
      NO_PROXY: '127.0.0.1,localhost,::1',
      no_proxy: '127.0.0.1,localhost,::1',
    })
  })
})

describe('Codex goal pursuit', () => {
  function harness(turnCount = 1) {
    type Handler = (params: unknown) => void
    const handlers = new Map<string, Set<Handler>>()
    const emit = (method: string, params: unknown) => {
      for (const handler of handlers.get(method) ?? []) handler(params)
    }
    let turns = 0
    const snapshot = (status: 'active' | 'complete') => ({
      threadId: 'thread-goal',
      objective: 'Finish',
      status,
      tokensUsed: turns * 100,
    })
    const client = {
      onNotification: (method: string, handler: Handler) => {
        const set = handlers.get(method) ?? new Set<Handler>()
        set.add(handler)
        handlers.set(method, set)
        return () => set.delete(handler)
      },
      onRequest: () => () => {},
      readRateLimits: async () => null,
      setGoal: vi.fn(async () => {
        turns += 1
        // A whole fast turn may arrive before the goal/set promise resumes.
        emit('turn/started', { threadId: 'thread-goal', turn: { id: `turn-${turns}` } })
        emit('item/agentMessage/delta', {
          threadId: 'thread-goal',
          turnId: `turn-${turns}`,
          itemId: `text-${turns}`,
          delta: 'Done',
        })
        emit('turn/completed', { threadId: 'thread-goal', turn: { id: `turn-${turns}`, status: 'completed' } })
        return { goal: snapshot('active') }
      }),
      getGoal: vi.fn(async () => ({ goal: turns < turnCount ? snapshot('active') : null })),
    }
    const session = new CodexRuntimeSession(
      { cwd: '/tmp', model: 'gpt-5', effort: 'xhigh' },
      createRuntimeContext({ resolveBinary: () => '/mock/codex' }),
    )
    const internals = session as unknown as {
      getClient(): typeof client
      resolveThreadId(): Promise<string>
      delay(): Promise<void>
    }
    vi.spyOn(internals, 'getClient').mockReturnValue(client)
    vi.spyOn(internals, 'resolveThreadId').mockResolvedValue('thread-goal')
    vi.spyOn(internals, 'delay').mockResolvedValue(undefined)
    return { session, client, handlers, internals }
  }

  it('captures fast auto-started turns and handles a cleared goal returned by goal/get', async () => {
    const { session, client, handlers, internals } = harness()
    const parts = []
    for await (const part of session.goal.run('Finish')) parts.push(part)
    expect(parts).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'Done' }))
    expect(parts).toContainEqual({ type: 'message-metadata', metadata: expect.objectContaining({ goal: null }) })
    expect(client.setGoal).toHaveBeenCalledWith(expect.objectContaining({ origin: 'user', objective: 'Finish' }))
    expect(internals.resolveThreadId).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ configOverrides: expect.objectContaining({ model_reasoning_effort: 'xhigh' }) }),
      undefined,
      'persistent',
      undefined,
    )
    expect([...handlers.values()].every((set) => set.size === 0)).toBe(true)
  })

  it('continues beyond 50 turns without inventing a user budget and marks continuations automatic', async () => {
    const { session, client } = harness(51)
    for await (const _part of session.goal.run('Finish')) {
      /* drain */
    }
    expect(client.setGoal).toHaveBeenCalledTimes(51)
    expect(client.setGoal).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ origin: 'automatic', objective: undefined }),
    )
  })
})

describe('Codex steer sent now', () => {
  function busySession() {
    const listeners = new Map<string, Set<(params: unknown) => void>>()
    const notify = (method: string, params: unknown) => {
      for (const listener of listeners.get(method) ?? []) listener(params)
    }
    let turns = 0
    const client = {
      startThread: async () => ({ thread: { id: 't' } }),
      resumeThread: async () => ({ thread: { id: 't' } }),
      retainThread: vi.fn(),
      onNotification: (method: string, listener: (params: unknown) => void) => {
        const set = listeners.get(method) ?? new Set()
        listeners.set(method, set.add(listener))
        return () => set.delete(listener)
      },
      onRequest: () => () => {},
      onServerRequest: () => () => {},
      readRateLimits: async () => null,
      startTurn: vi.fn(async (_params: { input: unknown }) => ({ turn: { id: `turn-${++turns}` } })),
      steerTurn: vi.fn(async (_params: { clientUserMessageId?: string }) => ({})),
      interruptTurn: vi.fn(async (_params: { turnId: string }) => {}),
    }
    const complete = (turnId: string, status: string) =>
      notify('turn/completed', { threadId: 't', turn: { id: turnId, status, items: [], error: null } })
    client.interruptTurn.mockImplementation(async ({ turnId }) => complete(turnId, 'interrupted'))
    const ctx = createRuntimeContext({ resolveBinary: () => '/mock/codex' })
    ctx.shared('codex:accounts', () => ({ generation: 0, enterTurn: async () => () => {} }))
    const session = new CodexRuntimeSession({ cwd: '/tmp' }, ctx)
    Object.assign(session, { client })
    const parts: RuntimeStreamPart[] = []
    const run = (async () => {
      for await (const part of session.send('first')) parts.push(part)
    })()
    const turnRunning = (count: number) =>
      vi.waitFor(() => {
        expect(client.startTurn).toHaveBeenCalledTimes(count)
        expect(listeners.get('turn/completed')?.size).toBeGreaterThan(0)
      })
    const started = (item: Record<string, unknown>) => notify('item/started', { threadId: 't', turnId: 'turn-1', item })
    const read = (index: number, turnId: string) =>
      notify('item/started', {
        threadId: 't',
        turnId,
        item: {
          type: 'userMessage',
          id: 'u',
          clientId: client.steerTurn.mock.calls[index][0].clientUserMessageId,
          content: [],
        },
      })
    return { session, client, parts, run, complete, turnRunning, read, started }
  }

  it('interrupts, then starts a turn with every steer Codex dropped', async () => {
    const { session, client, parts, run, complete, turnRunning, started } = busySession()
    await turnRunning(1)
    started({ type: 'commandExecution', id: 'cmd-1', command: 'sleep 20', status: 'inProgress' })
    await session.steer('one', { id: 'a' })
    await session.steer('two', { id: 'b' })
    expect(await session.sendSteerNow('b')).toBe(true)
    await turnRunning(2)
    expect(client.interruptTurn).toHaveBeenCalledWith({ threadId: 't', turnId: 'turn-1' })
    expect(JSON.stringify(client.startTurn.mock.calls[1][0].input)).toContain('one\\n\\ntwo')
    expect(await session.sendSteerNow('b')).toBe(false)
    complete('turn-2', 'completed')
    await run
    expect(parts.filter((p) => p.type === 'injected-input')).toEqual([
      { type: 'injected-input', id: 'a', text: 'one' },
      { type: 'injected-input', id: 'b', text: 'two' },
    ])
    expect(parts.filter((p) => p.type === 'finish')).toHaveLength(1)
    // Codex reports nothing for the tool it was running; the reply goes on, so its card has to end.
    expect(parts.findIndex((p) => p.type === 'tool-error' && p.toolCallId === 'cmd-1')).toBeLessThan(
      parts.findIndex((p) => p.type === 'injected-input'),
    )
    expect(parts.filter((p) => p.type === 'tool-error')).toHaveLength(1)
  })

  it('leaves a turn alone when it ended by itself with the steer read', async () => {
    const { session, client, run, complete, turnRunning, read } = busySession()
    await turnRunning(1)
    await session.steer('one', { id: 'a' })
    client.interruptTurn.mockImplementationOnce(async () => {
      read(0, 'turn-1')
      complete('turn-1', 'completed')
    })
    expect(await session.sendSteerNow('a')).toBe(true)
    await run
    expect(client.startTurn).toHaveBeenCalledTimes(1)
  })

  it('does not carry on after a failed interruption', async () => {
    const { session, client, run, complete, turnRunning } = busySession()
    await turnRunning(1)
    await session.steer('one', { id: 'a' })
    client.interruptTurn.mockRejectedValueOnce(new Error('closed'))
    await expect(session.sendSteerNow('a')).rejects.toThrow('closed')
    complete('turn-1', 'completed')
    await run
    expect(client.startTurn).toHaveBeenCalledTimes(1)
  })
})
