import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { rmSync } from 'node:fs'

const testDataDir = vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'operon_cua_repl-mcp-config-'))
  process.env.OPERON_DATA_DIR = dir
  return dir
})

afterAll(async () => rmSync(await testDataDir, { recursive: true, force: true }))

let embeddingEnabled = false
vi.mock('./vector/embeddings.js', () => ({ getEmbeddingConfig: () => ({ enabled: embeddingEnabled }) }))
vi.mock('./ai.js', () => ({
  getSessionManager: () => ({ listProviders: () => [] }),
}))
vi.mock('./adapter/bundled-cli-paths.js', () => ({ isAdapterAvailable: () => true }))

let browserUseEnabled = true
let computerUseEnabled = false
let chromeUseEnabled = false
vi.mock('./browser-use-config.js', () => ({
  getBrowserUseConfig: () => ({ enabled: browserUseEnabled }),
}))
vi.mock('./computer-use-config.js', () => ({
  getComputerUseConfig: () => ({ enabled: computerUseEnabled }),
}))
vi.mock('./chrome-use-config.js', () => ({
  getChromeUseConfig: () => ({ enabled: chromeUseEnabled }),
}))

type PluginMount = import('./operon-runtime/plugin-mcp.js').PluginMcpMount
let pluginMounts: PluginMount[] = []
vi.mock('./operon-runtime/plugin-mcp.js', async (original) => ({
  ...(await original<typeof import('./operon-runtime/plugin-mcp.js')>()),
  listPluginMcpMounts: () => pluginMounts,
}))

import { operonMcpApprovals } from './mcp-approval.js'
import { resolveSessionMcp, resolveMcpServersForSession, saveMcpServers } from './mcp-config.js'

describe('resolveMcpServersForSession', () => {
  beforeEach(() => {
    browserUseEnabled = true
    computerUseEnabled = false
    chromeUseEnabled = false
    embeddingEnabled = false
    pluginMounts = []
    saveMcpServers({})
  })

  it.each(['claude-code', 'codex', 'opencode', 'custom'])(
    'mounts vector memory for the extractor, never for a %s chat',
    (provider) => {
      embeddingEnabled = true
      expect(resolveMcpServersForSession(provider, { chatId: 42 })).not.toHaveProperty('memory')
      const mounts = resolveSessionMcp(provider, { vectorMemory: true })!
      expect(mounts.servers.memory).toMatchObject({ url: expect.stringContaining('/api/memory-mcp') })
      embeddingEnabled = false
      expect(resolveMcpServersForSession(provider, { vectorMemory: true })).not.toHaveProperty('memory')
    },
  )

  it('leaves a server the user named memory as theirs', () => {
    embeddingEnabled = true
    saveMcpServers({ memory: { command: 'mine' } })
    const mounts = resolveSessionMcp('codex', { chatId: 42 })!
    expect(mounts.servers.memory).toEqual({ command: 'mine' })
    expect(mounts.builtins).not.toHaveProperty('memory')
  })

  it('approves selected Antigravity tools in all modes on built-in mounts only', () => {
    const thirdParty = { command: 'third-party' }
    saveMcpServers({ memory: thirdParty, taskboard: thirdParty, bot_progress: thirdParty })
    const mounts = resolveSessionMcp('antigravity')!
    const rules = operonMcpApprovals('antigravity', mounts)!
    expect(rules).toHaveLength(1)
    expect(rules[0]).toEqual({
      server: 'external_agent',
      tools: expect.arrayContaining(['helper_start', 'helper_list', 'helper_continue', 'helper_stop']),
    })
    expect(rules[0].tools).not.toContain('external_agent_run')
    expect(rules[0].tools).not.toContain('board_dispatch')
    delete mounts.servers.external_agent
    expect(operonMcpApprovals('antigravity', mounts)).toBeUndefined()
  })

  it.each(['claude-code', 'qoder'])('preserves %s host grants for built-in servers only', (provider) => {
    const mounts = resolveSessionMcp(provider, { agentId: 1, projectId: 2 })!
    const rules = operonMcpApprovals(provider, mounts)!
    expect(rules).toContainEqual({ server: 'taskboard', tools: '*' })
    expect(rules).toContainEqual({
      server: 'external_agent',
      tools: expect.arrayContaining(['helper_start', 'external_agent_run']),
    })
    mounts.servers.taskboard = { command: 'replacement' }
    expect(operonMcpApprovals(provider, mounts)?.some((rule) => rule.server === 'taskboard')).toBe(false)
  })

  it('mounts plugin MCP servers for other agents but not for Operon itself', () => {
    const base = { pluginId: 'linear', pluginName: 'Linear', transport: 'http' as const }
    pluginMounts = [
      {
        ...base,
        kind: 'gateway',
        reason: 'oauth',
        name: 'plugin_linear_linear',
        server: 'linear',
        runtimeName: 'plugin-linear:linear',
      },
      {
        ...base,
        kind: 'direct',
        name: 'plugin_linear_docs',
        server: 'docs',
        runtimeName: 'plugin-linear:docs',
        entry: { type: 'http', url: 'https://docs.test/mcp' },
      },
      {
        ...base,
        kind: 'skip',
        reason: 'http server has no url',
        name: 'plugin_linear_x',
        server: 'x',
        runtimeName: 'plugin-linear:x',
      },
    ]
    const claude = resolveMcpServersForSession('claude-code', { chatId: 42 })
    expect(claude?.plugin_linear_linear).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:3100/api/mcp-gateway/plugin_linear_linear?chatId=42',
    })
    expect(claude?.plugin_linear_docs).toEqual({ type: 'http', url: 'https://docs.test/mcp' })
    expect(claude?.plugin_linear_x).toBeUndefined()
    expect(resolveMcpServersForSession('custom', { chatId: 42 })?.plugin_linear_linear).toBeUndefined()
  })

  it.each(['claude-code', 'codex', 'kimi', 'cursor', 'grok', 'copilot', 'antigravity', 'custom'])(
    'injects the conversation-scoped operon_cua_repl into %s',
    (providerId) => {
      const servers = resolveMcpServersForSession(providerId, { chatId: 42 })
      expect(servers?.operon_cua_repl).toEqual({
        type: 'http',
        url: 'http://127.0.0.1:3100/api/operon-cua-repl-mcp?sessionId=42',
        alwaysLoadTools: ['js', 'js_reset'],
      })
    },
  )

  it("leaves the conversation off shared OpenCode registrations and on everyone else's", () => {
    const opencode = resolveMcpServersForSession('opencode', { chatId: 42, cwd: '/w' })
    expect(opencode?.operon_cua_repl).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:3100/api/operon-cua-repl-mcp',
      alwaysLoadTools: ['js', 'js_reset'],
    })
    expect(opencode?.external_agent?.type === 'http' && opencode.external_agent.url).toBe(
      'http://127.0.0.1:3100/api/external-agent-mcp?caller=opencode&chatId=',
    )
    expect(opencode?.workflow?.type === 'http' && opencode.workflow.url).toBe(
      'http://127.0.0.1:3100/api/workflow-mcp?sessionId=&cwd=%2Fw',
    )
    const claude = resolveMcpServersForSession('claude-code', { chatId: 42, cwd: '/w' })
    expect(claude?.external_agent?.type === 'http' && claude.external_agent.url).toBe(
      'http://127.0.0.1:3100/api/external-agent-mcp?caller=claude-code&chatId=42',
    )
    expect(claude?.workflow?.type === 'http' && claude.workflow.url).toBe(
      'http://127.0.0.1:3100/api/workflow-mcp?sessionId=42&cwd=%2Fw',
    )
  })

  it('mounts only channel messaging for a channel without a repository', () => {
    const servers = resolveMcpServersForSession('codex', { chatId: 42, agentId: 1, channelId: 5 })
    expect(servers?.workspace_chat).toMatchObject({
      url: expect.stringContaining('sessionChatId=42&agentId=1&channelId=5'),
    })
    expect(servers?.taskboard).toBeUndefined()
  })

  it('mounts operon_cua_repl for Codex without adding a conflicting node_repl entry', () => {
    const servers = resolveMcpServersForSession('codex', {
      chatId: 42,
      agentId: 1,
      projectId: 1,
    })
    expect(servers?.operon_cua_repl).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:3100/api/operon-cua-repl-mcp?sessionId=42',
      alwaysLoadTools: ['js', 'js_reset'],
    })
    expect(servers?.node_repl).toBeUndefined()
    expect(servers?.workspace_chat).toBeDefined()
    expect(servers?.taskboard).toBeDefined()
  })

  it('withholds operon_cua_repl only when every feature is switched off', () => {
    // This is the gate that actually matters: with no operon_cua_repl there is no `js` tool, so
    // the model cannot execute JS at all — it cannot bootstrap the browser client or reach
    // the preloaded `sky`, whatever it may have read elsewhere. The skill only decides
    // whether the model is told; this decides whether it is possible.
    browserUseEnabled = false
    computerUseEnabled = false
    chromeUseEnabled = false
    expect(resolveMcpServersForSession('claude-code', { chatId: 42 })?.operon_cua_repl).toBeUndefined()
  })

  it.each([
    ['Browser Use alone', true, false, false],
    ['Computer Use alone', false, true, false],
    ['Chrome alone', false, false, true],
    ['all three', true, true, true],
  ])('mounts operon_cua_repl with %s enabled', (_label, browser, computer, chrome) => {
    // operon_cua_repl is ONE server hosting app control and both browser backends, so any feature on
    // its own has to bring it up. Gating it on Browser Use alone would hand a
    // Chrome-only user a skill pointing at a tool that was never mounted.
    browserUseEnabled = browser
    computerUseEnabled = computer
    chromeUseEnabled = chrome
    expect(resolveMcpServersForSession('claude-code', { chatId: 42 })?.operon_cua_repl).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:3100/api/operon-cua-repl-mcp?sessionId=42',
      alwaysLoadTools: ['js', 'js_reset'],
    })
  })

  it('keeps the rest of the MCP config intact when Browser Use is off', () => {
    browserUseEnabled = false
    computerUseEnabled = false
    chromeUseEnabled = false
    // The switch owns operon_cua_repl and nothing else — turning it off must not cost the
    // session its other first-party servers.
    const off = resolveMcpServersForSession('claude-code', { chatId: 42, agentId: 1, projectId: 1 })
    browserUseEnabled = true
    const on = resolveMcpServersForSession('claude-code', { chatId: 42, agentId: 1, projectId: 1 })
    delete on?.operon_cua_repl
    expect(off).toEqual(on)
  })

  it('keeps deterministic fake sessions free of external MCP tools', () => {
    expect(resolveMcpServersForSession('fake', { chatId: 42 })).toBeUndefined()
  })

  it.each(['codex', 'claude-code', 'opencode'])('preserves external Node REPL configuration on %s', (providerId) => {
    const external = { command: '/external/node_repl', args: ['--stdio'] }
    saveMcpServers({ node_repl: external })
    const servers = resolveMcpServersForSession(providerId, { chatId: 42 })
    expect(servers?.node_repl).toEqual(external)
    expect(servers?.operon_cua_repl).toMatchObject({ type: 'http' })
  })

  it.each(['node_repl', 'operon_node_repl'])(
    'removes the legacy Operon mount %s without retaining an alias',
    (name) => {
      saveMcpServers({ [name]: { type: 'http', url: 'http://127.0.0.1:3100/api/node-repl-mcp?sessionId=old' } })
      const servers = resolveMcpServersForSession('codex', { chatId: 42 })
      expect(servers).not.toHaveProperty(name)
      expect(servers?.operon_cua_repl).toMatchObject({ type: 'http' })
      browserUseEnabled = false
      expect(resolveMcpServersForSession('codex', { chatId: 42 })?.operon_cua_repl).toBeUndefined()
    },
  )

  it('preserves a remote external REPL even when its URL uses the old path', () => {
    const external = { type: 'http' as const, url: 'https://external.test/api/node-repl-mcp' }
    saveMcpServers({ node_repl: external })
    expect(resolveMcpServersForSession('codex', { chatId: 42 })?.node_repl).toEqual(external)
  })
})
