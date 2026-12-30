import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import { ANTIGRAVITY_CONFIG } from '../antigravity/config.js'
import { createRuntimeContext } from '../../context.js'
import { AcpRuntimeSession } from './session.js'
import type { AcpSessionCallbacks } from './connection.js'
import { buildAcpDescriptor } from './discovery.js'
import type { AcpProviderConfig } from './types.js'

const acquire = vi.hoisted(() => vi.fn())
vi.mock('./connection-registry.js', () => ({
  acquireAcpConnection: acquire,
  disposeAllAcpConnections: vi.fn(),
  isRetiredConnection: () => false,
}))

const config: AcpProviderConfig = {
  providerId: 'test',
  cliId: 'test',
  label: 'Test',
  logo: 'test',
  agentArgs: [],
  fallbackCommand: 'test',
  defaultModelId: 'old-default',
  defaultModeId: 'default',
  modes: [],
  modelProbe: 'session',
  features: { permissions: true, attachments: false, injection: false, sessionResume: true },
  extractModels: () => ({ models: [], fallback: true, currentModelId: 'old-default' }),
}
const select = (id: string, category: string, currentValue: string, values: string[]): acp.SessionConfigOption => ({
  id,
  name: id,
  category,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
})
const defaults = (): acp.SessionConfigOption[] => [
  select('model', 'model', 'model-a', ['model-a', 'model-b']),
  select('reasoning_effort', 'thought_level', 'high', ['low', 'high', 'xhigh']),
]
function harness(options: acp.SessionConfigOption[] | null = defaults()) {
  let callbacks: AcpSessionCallbacks | undefined
  let current = options ?? []
  const setConfig = vi.fn(async (params: acp.SetSessionConfigOptionRequest) => {
    current = current.map((option) =>
      option.id === params.configId ? ({ ...option, currentValue: params.value } as acp.SessionConfigOption) : option,
    )
    if (params.configId === 'model' && params.value === 'model-b') {
      current = [current[0], select('reasoning_effort', 'thought_level', 'low', ['low', 'high'])]
    }
    return { configOptions: current }
  })
  const prompt = vi.fn(async () => ({ stopReason: 'end_turn' as const }))
  const request = vi.fn(async (method: string, params: acp.SetSessionConfigOptionRequest) => {
    switch (method) {
      case 'session/new':
        return { sessionId: 's', configOptions: options ?? undefined }
      case 'session/load':
        return { configOptions: options ?? undefined }
      case 'session/set_config_option':
        return setConfig(params)
      case 'session/prompt':
        return prompt()
      default:
        return {}
    }
  })
  acquire.mockResolvedValue({
    connection: {
      agent: { request },
      registerSession: (_id: string, cb: AcpSessionCallbacks) => {
        callbacks = cb
        return () => {}
      },
    },
    initialize: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
    release: vi.fn(),
  })
  const permission = (params: acp.RequestPermissionRequest) => callbacks!.onRequestPermission(params)
  return {
    setConfig,
    request,
    prompt,
    permission,
    exit: () => callbacks?.onExit(new Error('crashed')),
    update: (next: acp.SessionConfigOption[]) =>
      callbacks?.onSessionUpdate({
        sessionId: 's',
        update: { sessionUpdate: 'config_option_update', configOptions: next },
      }),
  }
}
const ctx = createRuntimeContext()
beforeEach(() => acquire.mockReset())

describe('ACP session configuration', () => {
  it('applies initial effort before the first prompt and reads the actual default model', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp', effort: 'xhigh' }, config, ctx)
    for await (const _part of session.send('hello')) {
      /* drain */
    }
    expect(h.setConfig).toHaveBeenCalledWith({ sessionId: 's', configId: 'reasoning_effort', value: 'xhigh' })
    expect(h.setConfig.mock.invocationCallOrder[0]).toBeLessThan(h.prompt.mock.invocationCallOrder[0])
    expect(session.state()).toMatchObject({ currentModelId: 'model-a', currentThinkingLevel: 'xhigh' })
  })

  it('uses the config id advertised by the agent and handles grouped options', async () => {
    const h = harness([
      {
        id: 'thinking_level',
        name: 'Thinking',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [
          {
            group: 'levels',
            name: 'Levels',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
    ])
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, config, ctx)
    expect(await session.set({ effort: 'low' })).toEqual(['effort'])
    expect(h.setConfig).toHaveBeenCalledWith({ sessionId: 's', configId: 'thinking_level', value: 'low' })
    expect(session.state().thinkingLevels).toEqual([
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ])
  })

  it('refreshes effort choices after changing model and validates against the new list', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, config, ctx)
    expect(await session.set({ model: 'model-b', effort: 'high' })).toEqual(['model', 'effort'])
    expect(session.state().thinkingLevels?.map((level) => level.id)).toEqual(['low', 'high'])
    await expect(session.set({ effort: 'xhigh' })).rejects.toThrow('Unsupported')
    expect(h.setConfig).toHaveBeenCalledTimes(2)
  })

  it('updates state on idle notifications, including removing an effort selector', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, config, ctx)
    await session.set({})
    h.update([select('effort', 'thought_level', 'low', ['low'])])
    expect(session.state().currentThinkingLevel).toBe('low')
    h.update([])
    expect(session.state()).toMatchObject({ thinkingLevels: [], currentThinkingLevel: undefined })
  })

  it('does not report rejected or unconfirmed changes as applied', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, config, ctx)
    await session.set({})
    h.setConfig.mockRejectedValueOnce(new Error('Rejected'))
    await expect(session.set({ effort: 'low' })).rejects.toThrow('Rejected')
    expect(session.state().currentThinkingLevel).toBe('high')
    h.setConfig.mockResolvedValueOnce({ configOptions: defaults() })
    expect(await session.set({ effort: 'low' })).toEqual([])
    expect(session.state().currentThinkingLevel).toBe('high')
  })

  it('does not prompt or bypass a failed initial effort on the next send', async () => {
    const h = harness()
    h.setConfig.mockResolvedValue({ configOptions: defaults() })
    const session = new AcpRuntimeSession({ cwd: '/tmp', effort: 'low' }, config, ctx)
    const send = async () => {
      for await (const _part of session.send('hello')) {
        /* drain */
      }
    }
    await expect(send()).rejects.toThrow('did not apply reasoning effort')
    await expect(send()).rejects.toThrow('did not apply reasoning effort')
    expect(h.prompt).not.toHaveBeenCalled()
  })

  it('falls back to the model’s own effort when the saved one is not offered', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp', model: 'model-b', effort: 'xhigh' }, config, ctx)
    for await (const _part of session.send('hello')) {
      /* drain */
    }
    expect(h.prompt).toHaveBeenCalledOnce()
    expect(session.state()).toMatchObject({ currentModelId: 'model-b', currentThinkingLevel: 'low' })
  })

  it('prompts a model without effort choices even when one is saved', async () => {
    const h = harness([select('model', 'model', 'model-a', ['model-a'])])
    const session = new AcpRuntimeSession({ cwd: '/tmp', effort: 'high' }, config, ctx)
    for await (const _part of session.send('hello')) {
      /* drain */
    }
    expect(h.prompt).toHaveBeenCalledOnce()
    expect(h.setConfig).not.toHaveBeenCalled()
  })

  it('switches model but reports an effort it does not offer as not applied', async () => {
    harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, config, ctx)
    expect(await session.set({ model: 'model-b', effort: 'xhigh' })).toEqual(['model'])
  })

  it('keeps the chosen effort across a model switch that resets it', async () => {
    harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp', effort: 'high' }, config, ctx)
    expect(await session.set({ model: 'model-b' })).toEqual(['model'])
    expect(session.state().currentThinkingLevel).toBe('high')
  })

  it('lets a new selection replace one the session could not open with', async () => {
    harness([select('mode', 'mode', 'default', ['default', 'plan'])])
    const session = new AcpRuntimeSession({ cwd: '/tmp', mode: 'gone' }, config, ctx)
    await expect(session.set({})).rejects.toThrow('Unsupported')
    expect(await session.set({ mode: 'plan' })).toEqual(['mode'])
    expect(session.state().currentModeId).toBe('plan')
  })

  it('reopens with the last selection after the agent process exits', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp', model: 'model-a' }, config, ctx)
    await session.set({ model: 'model-b' })
    h.exit()
    await session.set({})
    expect(session.state().currentModelId).toBe('model-b')
  })

  it('loads config state on resume before applying the requested effort', async () => {
    const h = harness()
    const session = new AcpRuntimeSession({ cwd: '/tmp', resume: 's', effort: 'low' }, config, ctx)
    await session.set({})
    expect(h.setConfig).toHaveBeenCalledWith({ sessionId: 's', configId: 'reasoning_effort', value: 'low' })
    expect(session.state().currentThinkingLevel).toBe('low')
  })

  it('keeps legacy model switching and does not invent effort support', async () => {
    const h = harness(null)
    // Explicitly emulate a legacy session response without configOptions.
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, config, ctx)
    // No effort option is advertised even on an empty modern config response.
    await session.set({})
    h.update([])
    expect(await session.set({ model: 'legacy-model' })).toEqual(['model'])
    expect(h.request).toHaveBeenCalledWith('session/set_model', { sessionId: 's', modelId: 'legacy-model' })
    await expect(session.set({ effort: 'high' })).rejects.toThrow('does not offer reasoning effort')
  })

  it('lists each model’s own efforts when they were probed', () => {
    const level = (id: string) => ({ id, name: id })
    const descriptor = buildAcpDescriptor(
      config,
      { models: [], currentModelId: 'model-a', currentModeId: 'default' },
      {
        initialize: null,
        session: { sessionId: 's', configOptions: defaults() },
        commands: null,
        modelEfforts: new Map([
          ['model-a', { thinkingLevels: ['low', 'high'].map(level), currentThinkingLevel: 'high' }],
          ['model-b', { thinkingLevels: [], currentThinkingLevel: undefined }],
        ]),
      },
    )
    expect(descriptor.models.map((model) => [model.id, model.supportedEffortLevels, model.defaultEffort])).toEqual([
      ['model-a', ['low', 'high'], 'high'],
      ['model-b', [], undefined],
    ])
    expect(descriptor.thinkingLevels?.map((entry) => entry.id)).toEqual(['low', 'high'])
    expect(descriptor.currentModelId).toBe('model-a')
  })

  it('exposes discovered effort choices to the existing model endpoint', () => {
    const descriptor = buildAcpDescriptor(
      config,
      { models: [], fallback: true, currentModelId: 'old-default', currentModeId: 'default' },
      {
        initialize: null,
        session: { sessionId: 's', configOptions: defaults() },
        commands: null,
      },
    )
    expect(descriptor.modelsPending).toBeUndefined()
    expect(descriptor.currentModelId).toBe('model-a')
    expect(descriptor.thinkingLevels?.map((level) => level.id)).toEqual(['low', 'high', 'xhigh'])
    expect(descriptor.currentThinkingLevel).toBe('high')
    expect(descriptor.features.dynamicSwitch).toBe(true)
  })
})

describe('host approvals', () => {
  const rules = [{ server: 'docs', tools: ['lookup'], mode: 'auto' }]
  const adapter = { ...config, permissionMcpTool: ANTIGRAVITY_CONFIG.permissionMcpTool }
  const antigravity = { ...ANTIGRAVITY_CONFIG, fallbackCommand: 'agy' }
  const modes = (current: string) => [select('mode', 'mode', current, ['default', 'auto', 'plan'])]
  const mcpServers = { docs: { command: 'docs' }, other: { command: 'other' } }
  const allow = { optionId: 'ok', kind: 'allow_once', name: 'Allow' } as const
  const deny = { optionId: 'no', kind: 'reject_once', name: 'Deny' } as const
  const toolCall = {
    toolCallId: 't',
    title: 'MCP Tool lookup',
    rawInput: { ServerName: 'docs', ToolName: 'lookup', Arguments: {} },
  }

  async function run(
    h: ReturnType<typeof harness>,
    session: AcpRuntimeSession,
    call: acp.ToolCallUpdate = toolCall,
    options: acp.PermissionOption[] = [allow, deny],
  ) {
    let outcome: acp.RequestPermissionResponse['outcome'] | undefined
    h.prompt.mockImplementationOnce(async () => {
      outcome = (await h.permission({ sessionId: 's', toolCall: call, options })).outcome
      return { stopReason: 'end_turn' }
    })
    const events = []
    for await (const part of session.send('hello')) {
      events.push(part.type)
      if (part.type === 'tool-approval-request') session.respond(part.approvalId, { type: 'deny' })
    }
    return { events, outcome }
  }

  it('adds Bypass to both live and fallback Antigravity menus without changing the default', () => {
    for (const session of [null, { sessionId: 's', configOptions: modes('default') }]) {
      const descriptor = buildAcpDescriptor(
        antigravity,
        { models: [], currentModelId: 'a', currentModeId: 'default' },
        { session, initialize: null, commands: null },
      )
      expect(descriptor.currentModeId).toBe('default')
      expect(descriptor.modes.map((m) => m.id)).toEqual([
        'default',
        ...(session ? [] : ['accept-edits']),
        'auto',
        'plan',
        'bypassPermissions',
      ])
    }
  })

  it('runs Bypass over Default on resume, approves each tool once and keeps tool calls visible', async () => {
    const h = harness(modes('auto'))
    const session = new AcpRuntimeSession({ cwd: '/tmp', resume: 's', mode: 'bypassPermissions' }, antigravity, ctx)
    const always = { optionId: 'always', kind: 'allow_always', name: 'Always allow' } as const
    for (const call of [
      toolCall,
      { toolCallId: 'cmd', title: 'Run command' },
      { toolCallId: 'edit', title: 'Edit file' },
    ]) {
      const result = await run(h, session, call, [always, allow, deny])
      expect(result.outcome).toEqual({ outcome: 'selected', optionId: 'ok' })
      expect(result.events).toContain('tool-call')
      expect(result.events).not.toContain('tool-approval-request')
    }
    expect(h.setConfig).toHaveBeenCalledOnce()
    expect(h.setConfig).toHaveBeenCalledWith({ sessionId: 's', configId: 'mode', value: 'default' })
    expect(session.state().currentModeId).toBe('bypassPermissions')
  })

  it('switches Bypass independently of the native mode and leaves questions and persistent grants to the user', async () => {
    const h = harness(modes('default'))
    const session = new AcpRuntimeSession({ cwd: '/tmp' }, antigravity, ctx)
    expect((await run(h, session)).events).toContain('tool-approval-request')
    expect(await session.set({ mode: 'bypassPermissions' })).toEqual(['mode'])
    h.update(modes('default'))
    expect(session.state().currentModeId).toBe('bypassPermissions')
    expect((await run(h, session)).outcome).toEqual({ outcome: 'selected', optionId: 'ok' })
    const other = { ...allow, name: 'Other answer', optionId: 'other' }
    for (const options of [
      [allow, other, deny],
      [{ ...allow, kind: 'allow_always' as const }, deny],
    ]) {
      expect((await run(h, session, toolCall, options)).events).toContain('tool-approval-request')
    }
    expect(await session.set({ mode: 'default' })).toEqual(['mode'])
    expect((await run(h, session)).events).toContain('tool-approval-request')
    expect(h.setConfig).not.toHaveBeenCalled()
    await session.set({ mode: 'auto' })
    expect((await run(h, session)).events).toContain('tool-approval-request')
  })

  it('does not bypass when the CLI refuses Default or changes to Plan', async () => {
    const h = harness(modes('auto'))
    const session = new AcpRuntimeSession({ cwd: '/tmp', mode: 'bypassPermissions' }, antigravity, ctx)
    h.setConfig.mockResolvedValueOnce({ configOptions: modes('auto') })
    await expect(session.set({})).rejects.toThrow('could not enter Bypass')
    expect(h.prompt).not.toHaveBeenCalled()
    await session.set({})
    h.update(modes('plan'))
    expect(session.state().currentModeId).toBe('plan')
    expect((await run(h, session)).events).toContain('tool-approval-request')
  })

  it('does not intercept another provider’s native mode with the same id', async () => {
    const h = harness(null)
    const session = new AcpRuntimeSession({ cwd: '/tmp', mode: 'bypassPermissions' }, config, ctx)
    expect((await run(h, session)).events).toContain('tool-approval-request')
    expect(h.request).toHaveBeenCalledWith('session/set_mode', { sessionId: 's', modeId: 'bypassPermissions' })
  })

  it('rejects late permission requests even with Bypass selected', async () => {
    const h = harness(modes('default'))
    const session = new AcpRuntimeSession({ cwd: '/tmp', mode: 'bypassPermissions' }, antigravity, ctx)
    await session.set({})
    const response = await h.permission({ sessionId: 's', toolCall, options: [allow, deny] })
    expect(response.outcome).toEqual({ outcome: 'selected', optionId: 'no' })
  })

  it('honors an unscoped grant across all Antigravity modes', async () => {
    const h = harness()
    const session = new AcpRuntimeSession(
      {
        cwd: '/tmp',
        mcpServers,
        mcpAutoApprove: [{ server: 'docs', tools: ['lookup'] }],
      },
      adapter,
      ctx,
    )
    for (const { id } of ANTIGRAVITY_CONFIG.modes) {
      await session.set({ mode: id })
      expect(session.state().currentModeId).toBe(id)
      const result = await run(h, session)
      expect(result.outcome).toEqual({ outcome: 'selected', optionId: 'ok' })
      expect(result.events).not.toContain('tool-approval-request')
    }
  })

  it('allows once, keeps the tool event and respects a live mode change', async () => {
    const h = harness()
    const session = new AcpRuntimeSession(
      { cwd: '/tmp', mode: 'auto', mcpServers, mcpAutoApprove: rules },
      adapter,
      ctx,
    )
    const result = await run(h, session)
    expect(result.outcome).toEqual({ outcome: 'selected', optionId: 'ok' })
    expect(result.events).toContain('tool-call')
    expect(result.events).not.toContain('tool-approval-request')
    await session.set({ mode: 'plan' })
    expect((await run(h, session)).outcome).toEqual({ outcome: 'selected', optionId: 'no' })
  })

  it('keeps the normal approval path without a matching, mounted rule', async () => {
    for (const params of [{ mcpServers }, { mcpAutoApprove: rules }]) {
      const h = harness()
      const session = new AcpRuntimeSession({ cwd: '/tmp', mode: 'auto', ...params }, adapter, ctx)
      expect((await run(h, session)).events).toContain('tool-approval-request')
    }
  })

  it('asks if the selected mode could not be applied', async () => {
    const h = harness(null)
    h.request
      .mockResolvedValueOnce({ sessionId: 's', configOptions: undefined })
      .mockRejectedValueOnce(new Error('unsupported mode'))
    const session = new AcpRuntimeSession(
      { cwd: '/tmp', mode: 'auto', mcpServers, mcpAutoApprove: rules },
      adapter,
      ctx,
    )
    expect((await run(h, session)).events).toContain('tool-approval-request')
    expect(h.request).toHaveBeenCalledWith('session/set_mode', { sessionId: 's', modeId: 'auto' })
  })

  it('asks after a provider-side switch out of Auto', async () => {
    const options = [select('mode', 'mode', 'auto', ['default', 'auto'])]
    const h = harness(options)
    const session = new AcpRuntimeSession(
      { cwd: '/tmp', mode: 'auto', mcpServers, mcpAutoApprove: rules },
      adapter,
      ctx,
    )
    await session.set({})
    h.update([select('mode', 'mode', 'default', ['default', 'auto'])])
    expect((await run(h, session)).events).toContain('tool-approval-request')
  })

  it('never guesses identity, answers a question or grants persistent access', async () => {
    const h = harness()
    const session = new AcpRuntimeSession(
      { cwd: '/tmp', mode: 'auto', mcpServers, mcpAutoApprove: rules },
      adapter,
      ctx,
    )
    for (const call of [
      { ...toolCall, title: 'Shell' },
      { ...toolCall, rawInput: undefined },
      { ...toolCall, rawInput: { ...toolCall.rawInput, ServerName: 'other' } },
      { ...toolCall, title: 'MCP Tool remove', rawInput: { ...toolCall.rawInput, ToolName: 'remove' } },
    ])
      expect((await run(h, session, call)).events).toContain('tool-approval-request')
    for (const kind of ['allow_always', 'allow_once'] as const) {
      const options = [{ ...allow, kind, optionId: 'another' }, ...(kind === 'allow_once' ? [allow] : []), deny]
      expect((await run(h, session, toolCall, options)).events).toContain('tool-approval-request')
    }
  })
})
