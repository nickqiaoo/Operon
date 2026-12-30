import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_CONFIG,
  antigravityToolHookArgs,
  antigravityToolTitle,
  ANTIGRAVITY_DEFAULT_MODEL_ID,
  parseSystemHttpsProxy,
} from './config.js'
import { buildAcpDescriptor, type AcpDiscoveryContext } from '../acp/index.js'

/** The shape Antigravity actually returns from `session/new`, trimmed. */
const sessionCtx = (models: Array<{ modelId: string; name?: string }>, current?: string) =>
  ({
    initialize: null,
    commands: null,
    session: { sessionId: 's1', models: { availableModels: models, currentModelId: current } },
  }) as unknown as AcpDiscoveryContext

describe('ANTIGRAVITY_CONFIG.extractModels', () => {
  it('distinguishes a static fallback from the same model advertised by the CLI', () => {
    const descriptor = (ctx: AcpDiscoveryContext) =>
      buildAcpDescriptor(
        ANTIGRAVITY_CONFIG,
        {
          ...ANTIGRAVITY_CONFIG.extractModels(ctx),
          currentModeId: 'default',
        },
        ctx,
      )
    expect(descriptor(sessionCtx([])).modelsPending).toBe(true)
    expect(descriptor(sessionCtx([{ modelId: ANTIGRAVITY_DEFAULT_MODEL_ID }])).modelsPending).toBeUndefined()
  })

  it('reads the model list off session/new, not initialize', () => {
    const { models } = ANTIGRAVITY_CONFIG.extractModels(
      sessionCtx([
        { modelId: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)' },
        { modelId: 'claude-opus-4-6-thinking', name: 'Claude Opus 4.6 (Thinking)' },
      ]),
    )

    expect(models.map((m) => m.id)).toEqual(['gemini-3.8-flash-high', 'claude-opus-4-6-thinking'])
    expect(models[0].providerId).toBe('antigravity')
  })

  it('honours the caller’s model when the agent still offers it', () => {
    const { currentModelId } = ANTIGRAVITY_CONFIG.extractModels(
      sessionCtx([{ modelId: 'a' }, { modelId: 'b' }], 'a'),
      'b',
    )
    expect(currentModelId).toBe('b')
  })

  it('falls back to the agent’s own current model when the preference is gone', () => {
    const { currentModelId } = ANTIGRAVITY_CONFIG.extractModels(
      sessionCtx([{ modelId: 'a' }, { modelId: 'b' }], 'a'),
      'retired-model',
    )
    expect(currentModelId).toBe('a')
  })

  it('uses the agent\u2019s advertised current model over our static default', () => {
    // The shared ACP session only calls setSessionModel when the selection
    // differs from `defaultModelId`, so if these disagree operon shows one
    // model while the agent runs another.
    const { currentModelId } = ANTIGRAVITY_CONFIG.extractModels(
      sessionCtx(
        [{ modelId: 'gemini-3.8-flash-high' }, { modelId: ANTIGRAVITY_DEFAULT_MODEL_ID }],
        ANTIGRAVITY_DEFAULT_MODEL_ID,
      ),
    )
    expect(currentModelId).toBe(ANTIGRAVITY_DEFAULT_MODEL_ID)
  })

  it('never keeps a preferred id the agent does not advertise', () => {
    const { currentModelId } = ANTIGRAVITY_CONFIG.extractModels(
      sessionCtx([{ modelId: 'gemini-pro-agent' }, { modelId: 'gemini-3.7-flash-high' }], 'gemini-3.7-flash-high'),
      'gemini-3.1-pro-high',
    )
    expect(currentModelId).toBe('gemini-3.7-flash-high')
  })

  it('prefers our default over the first entry when the agent names none', () => {
    const { currentModelId } = ANTIGRAVITY_CONFIG.extractModels(
      sessionCtx([{ modelId: 'gemini-3.8-flash-low' }, { modelId: ANTIGRAVITY_DEFAULT_MODEL_ID }]),
    )
    expect(currentModelId).toBe(ANTIGRAVITY_DEFAULT_MODEL_ID)
  })

  it('serves a static model when the probe came back empty', () => {
    // A failed probe (agent not installed, not signed in) must still yield a
    // usable descriptor rather than an empty model picker.
    const { models, currentModelId } = ANTIGRAVITY_CONFIG.extractModels({
      initialize: null,
      session: null,
      commands: null,
    })
    expect(models).toHaveLength(1)
    expect(currentModelId).toBe(ANTIGRAVITY_DEFAULT_MODEL_ID)
  })
})

describe('ANTIGRAVITY_CONFIG.patchEnv', () => {
  const patch = (env: Record<string, string>) => ANTIGRAVITY_CONFIG.patchEnv!(env)

  it('never overrides a proxy the user configured themselves', async () => {
    // Whatever they set is deliberate — including a SOCKS one they know works.
    for (const key of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
      const env = { [key]: 'socks5://127.0.0.1:1080', PATH: '/usr/bin' }
      expect(await patch(env)).toEqual(env)
    }
  })

  it('only ever adds an http proxy, and keeps local servers off it', async () => {
    const patched = await patch({ PATH: '/usr/bin' })
    expect(patched.PATH).toBe('/usr/bin')
    if (patched.HTTPS_PROXY === undefined) return
    expect(patched.HTTPS_PROXY).toMatch(/^http:\/\//)
    expect(patched.NO_PROXY).toContain('127.0.0.1')
  })

  it('reads the system HTTPS proxy from scutil', () => {
    const scutil = (enabled: 0 | 1) =>
      `<dictionary> {\n  HTTPSEnable : ${enabled}\n  HTTPSPort : 7890\n  HTTPSProxy : 127.0.0.1\n  SOCKSEnable : 1\n}`
    expect(parseSystemHttpsProxy(scutil(1))).toBe('http://127.0.0.1:7890')
    expect(parseSystemHttpsProxy(scutil(0))).toBeNull()
    expect(parseSystemHttpsProxy('')).toBeNull()
  })
})

describe('ANTIGRAVITY_CONFIG shape', () => {
  it('shares one process between the conversations of a workspace', () => {
    expect(ANTIGRAVITY_CONFIG.agentArgs).toEqual(['acp'])
  })

  it('discovers models through a temporary ACP session', () => {
    expect(ANTIGRAVITY_CONFIG.modelProbe).toBe('session')
  })

  it('exposes the modes the agent advertises', () => {
    expect(ANTIGRAVITY_CONFIG.modes.map((m) => m.id)).toEqual(['default', 'accept-edits', 'auto', 'plan'])
    expect(ANTIGRAVITY_CONFIG.defaultModeId).toBe('default')
  })

  it('maps the old ACP server’s modes onto ones that exist', () => {
    const modes = ANTIGRAVITY_CONFIG.modes.map((m) => m.id)
    for (const id of ['auto_edit', 'yolo']) expect(modes).toContain(ANTIGRAVITY_CONFIG.modeAliases?.[id])
  })
})

describe('antigravityToolTitle', () => {
  const servers = ['docs', 'docs_api', 'visual', 'external_agent']

  it('names MCP calls the way every other agent does', () => {
    expect(antigravityToolTitle('Run mcp_visual_html_render', servers)).toBe('mcp__visual__html_render')
    expect(antigravityToolTitle('mcp_external_agent_workspace_create', servers)).toBe(
      'mcp__external_agent__workspace_create',
    )
    expect(antigravityToolTitle('Run mcp_docs_api_search', servers)).toBe('mcp__docs_api__search')
  })

  it('drops the suffix given to another conversation’s server of the same name', () => {
    expect(antigravityToolTitle('Run mcp_visual_689c86ad_html_render', servers)).toBe('mcp__visual__html_render')
  })

  it('leaves everything else alone', () => {
    for (const title of ['Run npm test', 'Run mcp_own_server_tool', 'Read a.txt', 'mcp_visual_']) {
      expect(antigravityToolTitle(title, servers)).toBe(title)
    }
  })
})

describe('ANTIGRAVITY_CONFIG.systemPromptMeta', () => {
  const initialize = (meta?: Record<string, unknown>) =>
    ({ protocolVersion: 1, agentCapabilities: { ...(meta ? { _meta: meta } : {}) } }) as Parameters<
      NonNullable<typeof ANTIGRAVITY_CONFIG.systemPromptMeta>
    >[1]

  it('uses _meta.antigravity.systemPrompt when the server advertises it', () => {
    expect(
      ANTIGRAVITY_CONFIG.systemPromptMeta?.(
        'Be brief.',
        initialize({ antigravity: { tier: true, systemPrompt: { append: true } } }),
      ),
    ).toEqual({ antigravity: { systemPrompt: { append: 'Be brief.' } } })
  })

  it('leaves an older server to the first-prompt preamble', () => {
    expect(ANTIGRAVITY_CONFIG.systemPromptMeta?.('Be brief.', initialize())).toBeUndefined()
    expect(
      ANTIGRAVITY_CONFIG.systemPromptMeta?.('Be brief.', initialize({ antigravity: { tier: true } })),
    ).toBeUndefined()
  })
})

it('hooks tool calls from a folder of its own', async () => {
  const command = 'curl -K "/run/antigravity.curlrc" || echo {}'
  const args = await antigravityToolHookArgs(command)
  try {
    expect(args).toEqual(['--add-dir', expect.stringContaining('operon-antigravity-')])
    expect(await antigravityToolHookArgs(command)).toEqual(args)
    const hooks = JSON.parse(await readFile(path.join(args[1], '.agents', 'hooks.json'), 'utf8'))
    expect(hooks.operon.PreToolUse[0].hooks[0]).toMatchObject({ type: 'command', command })
  } finally {
    await rm(args[1], { recursive: true, force: true })
  }
})
