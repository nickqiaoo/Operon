import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpenArtifactsHostAction, OpenArtifactsHostResult } from '../../../../shared/open-artifacts.js'
import { OpenArtifactsHarness, cleanWakeText } from './harness.js'
import {
  answerOpenArtifactsAction,
  pendingOpenArtifactsActions,
  requestOpenArtifactsAction,
  resetOpenArtifactsActionsForTests,
  subscribeOpenArtifactsActions,
} from './host-actions.js'
import {
  MCP_APP_EXTENSION,
  MCP_APP_MIME,
  UpstreamOpenArtifactsMcp,
  callerSession,
  draftSessionName,
  enhanceInstructions,
  enhanceResourceReadResult,
  enhanceResourcesListResult,
  enhanceToolsListResult,
  extractMentionItems,
  stopStaleDaemonIfNeeded,
  withCallerSession,
} from './upstream-mcp.js'
import { createOpenArtifactsRuntime, openArtifactsHostRoutes } from '../../routes/open-artifacts-mcp.js'
import { LocalEnvironment } from 'operon-agents'
import { OperonPluginManager } from '../operon-runtime/codex-plugin-apps.js'
import { openArtifactsAssets, openArtifactsPluginId } from '../operon-runtime/builtin-open-artifacts.js'

afterEach(() => {
  resetOpenArtifactsActionsForTests()
})

describe('built-in open-artifacts upstream transforms', () => {
  it('appends Operon deep-link instructions once', () => {
    const out = enhanceInstructions('Base instructions.')
    expect(out).toContain('operon://plugins/open-artifacts/app/ShowArtifact?path=/a/<artifact_id>')
    expect(enhanceInstructions(out)).toBe(out)
  })

  it('maps calling chat and draft sessions safely', () => {
    expect(callerSession({ 'operon/sessionId': 7 })).toBe('operon-session-7')
    expect(callerSession({ 'operon/sessionId': 'x' })).toBeUndefined()
    expect(callerSession(undefined)).toBeUndefined()
    expect(draftSessionName('draft-1')).toBe('operon-draft-draft-1')
    expect(draftSessionName('bad/session')).toBeUndefined()
    expect(draftSessionName('')).toBeUndefined()

    expect(withCallerSession({ name: 'Artifact', _meta: { 'operon/sessionId': 7 } }, 'operon-session-7')).toEqual({
      name: 'Artifact',
      _meta: { 'operon/sessionId': 7, sessionId: 'operon-session-7' },
    })
    const named = { name: 'Artifact', _meta: { 'operon/sessionId': 7, threadId: 't' } }
    expect(withCallerSession(named, 'operon-session-7')).toBe(named)
  })

  it('adds openai/ui entrypoints to ShowArtifact and appends app-only search/bind tools without poll tools', () => {
    const out = enhanceToolsListResult({
      tools: [
        { name: 'Artifact', inputSchema: { type: 'object' } },
        {
          name: 'ShowArtifact',
          _meta: { ui: { resourceUri: 'ui://open-artifacts/view.html' } },
        },
      ],
    })
    const tools = out.tools as Array<Record<string, unknown>>
    const show = tools.find((t) => t.name === 'ShowArtifact')
    expect((show?._meta as Record<string, unknown>)['openai/ui']).toEqual({
      entrypoints: [{ type: 'global' }, { type: 'thread' }],
    })
    const appOnly = tools.filter((t) => typeof t.name === 'string' && t.name.startsWith('operon_'))
    expect(appOnly.map((t) => t.name)).toEqual(['operon_search_artifacts', 'operon_bind_artifact'])
  })

  it('injects lean view enhancement without pollLoop and preserves loopbackNetwork permission', () => {
    const list = enhanceResourcesListResult({
      resources: [
        {
          uri: 'ui://open-artifacts/view.html',
          mimeType: 'text/html;profile=mcp-app',
          _meta: {
            ui: { csp: { frameDomains: ['http://127.0.0.1:43210'] } },
            'openai/ui': { permissions: { loopbackNetwork: {} } },
          },
        },
      ],
    })
    const resMeta = (list.resources[0] as Record<string, unknown>)._meta as Record<string, unknown>
    expect(resMeta['openai/ui']).toEqual({
      permissions: { loopbackNetwork: {} },
      availableDisplayModes: ['inline', 'fullscreen'],
    })

    const read = enhanceResourceReadResult({
      contents: [
        {
          uri: 'ui://open-artifacts/view.html',
          mimeType: 'text/html;profile=mcp-app',
          text: '<!doctype html><html><body><iframe id="page"></iframe></body></html>',
          _meta: {
            ui: { csp: { frameDomains: ['http://127.0.0.1:43210'] } },
            'openai/ui': { permissions: { loopbackNetwork: {} } },
          },
        },
      ],
    })
    const html = (read.contents[0] as { text: string }).text
    expect(html).toContain("rpc('ui/update-model-context'")
    expect(html).toContain('operon_bind_artifact')
    expect(html).toContain('operon/draftSession')
    expect(html).not.toContain('operon_poll_wakes')
    expect(html).not.toContain('pollLoop')
    const injectedScript = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1]
    expect(injectedScript).toBeTruthy()
    expect(() => new Function(injectedScript!)).not.toThrow()
  })

  it('filters Artifact list output into openai/mentions resource links', () => {
    const items = extractMentionItems(
      {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              artifacts: [
                { id: 'art_abc123', title: 'Q4 Pitch Deck', type: 'slides' },
                { id: 'art_def456', title: 'System Architecture', type: 'whiteboard' },
              ],
            }),
          },
        ],
      },
      'pitch',
    )
    expect(items).toEqual([
      {
        type: 'resource_link',
        name: 'Q4 Pitch Deck',
        uri: 'open-artifacts://artifact/art_abc123',
        description: 'slides',
      },
    ])
  })

  it('stops a stale daemon whose library assets return 404', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oa-stale-daemon-'))
    try {
      await writeFile(
        join(dir, 'daemon.json'),
        JSON.stringify({ url: 'http://127.0.0.1:4800', token: 'secret', pid: process.pid }),
      )
      const stop = vi.fn()
      const okFetch = (async () => ({ ok: true, body: { cancel: async () => {} } })) as unknown as typeof fetch
      const badFetch = (async () => ({ ok: false, status: 404, body: { cancel: async () => {} } })) as unknown as typeof fetch

      expect(await stopStaleDaemonIfNeeded('open-artifacts.mjs', { OPEN_ARTIFACTS_HOME: dir }, okFetch, stop)).toBe(false)
      expect(stop).not.toHaveBeenCalled()

      expect(await stopStaleDaemonIfNeeded('open-artifacts.mjs', { OPEN_ARTIFACTS_HOME: dir }, badFetch, stop)).toBe(true)
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('closes both connections once and prevents reopening on shutdown', async () => {
    const runtime = createOpenArtifactsRuntime()
    const disconnect = vi.spyOn(runtime.harness, 'close')
    const stop = vi.spyOn(runtime.upstream, 'close')
    runtime.close()
    runtime.close()
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(await runtime.harness.ensureConnected()).toBe(false)
    await expect(runtime.upstream.ensureStarted()).rejects.toThrow('closed')
  })

  it('does not spawn MCP if shutdown happens during the daemon check', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oa-quit-'))
    try {
      const upstream = new UpstreamOpenArtifactsMcp({
        args: ['-e', 'process.exit(1)'],
        env: { OPEN_ARTIFACTS_HOME: dir },
      })
      const starting = upstream.ensureStarted()
      upstream.close()
      await expect(starting).rejects.toThrow('closed')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each([
    [{}, '60000'],
    [{ OPEN_ARTIFACTS_IDLE_MS: '0' }, '0'],
    [{ OPEN_ARTIFACT_IDLE_MS: '120000' }, '120000'],
  ])('passes the daemon idle timeout to MCP for %j', async (env, expected) => {
    const fakeUpstream = `
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id } = JSON.parse(line)
        if (id) console.log(JSON.stringify({ id, result: process.env.OPEN_ARTIFACTS_IDLE_MS }))
      })
    `
    const upstream = new UpstreamOpenArtifactsMcp({ env, skipDaemonCheck: true, args: ['-e', fakeUpstream] })
    try {
      expect(await upstream.request('timeout')).toBe(expected)
    } finally {
      upstream.close()
    }
  })

  it('declares MCP App UI extension on upstream initialize so ShowArtifact is exposed', async () => {
    const fakeUpstream = `
      const rl = require('node:readline').createInterface({ input: process.stdin });
      let showsApps = false;
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          const ui = msg.params?.capabilities?.extensions?.['${MCP_APP_EXTENSION}'];
          showsApps = !!(ui && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes('${MCP_APP_MIME}'));
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {}, resources: {} } } }));
        } else if (msg.method === 'tools/list') {
          const tools = showsApps
            ? [{ name: 'Artifact', inputSchema: { type: 'object' } }, { name: 'ShowArtifact', _meta: { ui: { resourceUri: 'ui://open-artifacts/view.html' } } }]
            : [{ name: 'Artifact', inputSchema: { type: 'object' } }];
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools } }));
        }
      });
    `
    const upstream = new UpstreamOpenArtifactsMcp({
      command: process.execPath,
      args: ['-e', fakeUpstream],
      skipDaemonCheck: true,
    })
    try {
      const raw = (await upstream.request('tools/list', {})) as Record<string, unknown>
      const enhanced = enhanceToolsListResult(raw)
      const tools = enhanced.tools as Array<Record<string, unknown>>
      const show = tools.find((t) => t.name === 'ShowArtifact')
      expect(show).toBeDefined()
      expect((show?._meta as Record<string, unknown>)['openai/ui']).toEqual({
        entrypoints: [{ type: 'global' }, { type: 'thread' }],
      })
    } finally {
      upstream.close()
    }
  })

  it('installs the built-in open-artifacts plugin cleanly in OperonPluginManager', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-plugin-mgr-'))
    try {
      const pm = new OperonPluginManager({ environment: new LocalEnvironment(home), homeDir: home })
      await pm.load()
      const rec = await pm.install(openArtifactsAssets())
      expect(rec.id).toBe(openArtifactsPluginId)
      expect(rec.state).toBe('ok')
      expect(rec.enabled).toBe(true)
      expect(rec.diagnostics).toEqual([])
      const exports = pm.mcpServerExports(() => false)
      const oaExport = exports.find((e) => e.pluginId === openArtifactsPluginId)
      expect(oaExport).toBeDefined()
      expect(oaExport?.runtimeName).toBe('plugin-open-artifacts:open-artifacts')
      expect(oaExport?.requiresOAuth).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('built-in OpenArtifactsHarness', () => {
  it('handles wake.deliver, host.open, session.models, and session.start callbacks', async () => {
    const received: Array<Omit<OpenArtifactsHostAction, 'id'>> = []
    const requestAction = vi.fn(
      async (input: Omit<OpenArtifactsHostAction, 'id'>): Promise<OpenArtifactsHostResult> => {
        received.push(input)
        if (input.kind === 'wake') return { ok: true, status: 'delivered' }
        if (input.kind === 'open') return { ok: true, opened: true }
        return { ok: true, draftSession: 'tab-new-1', workspace: '/repo/app' }
      },
    )

    const harness = new OpenArtifactsHarness({
      storage: {
        getChatMeta: (id) =>
          id === 42 ? ({ id: 42, title: 'Fix Deck', workspaceId: 5, providerId: 'codex' } as never) : undefined,
      },
      listProviders: () => [
        { id: 'claude-code', label: 'Claude Code', available: true },
        { id: 'codex', label: 'Codex', available: true },
        { id: 'unavailable-cli', label: 'Unavailable', available: false },
      ],
      requestAction: requestAction as typeof requestOpenArtifactsAction,
    })
    vi.spyOn(harness, 'ensureSession').mockResolvedValue(true)

    try {
      // 1. wake.deliver
      const wakeRes = await harness.handleDaemonCall('wake.deliver', {
        session: 'operon-session-42',
        text: 'Make the KPI cards larger',
        artifact: 'open-artifacts://artifact/art_1',
        artifactId: 'art_1',
      })
      expect(wakeRes).toEqual({ status: 'delivered' })
      expect(received[0]).toEqual({
        kind: 'wake',
        chatId: 42,
        workspaceId: 5,
        chatTitle: 'Fix Deck',
        providerId: 'codex',
        text: 'Make the KPI cards larger',
        artifact: 'open-artifacts://artifact/art_1',
        artifactId: 'art_1',
      })

      // 2. host.open
      const openRes = await harness.handleDaemonCall('host.open', {
        session: 'operon-session-42',
        url: 'open-artifacts://artifact/art_1',
        view_url: 'http://127.0.0.1:4800/a/art_1',
        title: 'Sales Dashboard',
      })
      expect(openRes).toEqual({ opened: true })
      expect(received[1]).toEqual({
        kind: 'open',
        chatId: 42,
        workspaceId: 5,
        chatTitle: 'Fix Deck',
        providerId: 'codex',
        artifactId: 'art_1',
        url: 'open-artifacts://artifact/art_1',
        viewUrl: 'http://127.0.0.1:4800/a/art_1',
        title: 'Sales Dashboard',
      })

      // 3. session.models lists only available Operon providers
      const modelsRes = await harness.handleDaemonCall('session.models', {})
      expect(modelsRes).toEqual({
        models: [
          { id: 'claude-code', name: 'Claude Code' },
          { id: 'codex', name: 'Codex' },
        ],
      })

      // 4. session.start forwards chosen provider & artifact root and returns attached draft session
      const startRes = await harness.handleDaemonCall('session.start', {
        text: 'Build a revenue dashboard',
        model: 'codex',
        artifact: {
          id: 'art_2',
          url: 'open-artifacts://artifact/art_2',
          root: '/repo/app/artifacts/art_2',
        },
      })
      expect(startRes).toEqual({
        started: true,
        session: 'operon-draft-tab-new-1',
        workspace: '/repo/app',
      })
      expect(received[2]).toEqual({
        kind: 'start-session',
        artifactId: 'art_2',
        url: 'open-artifacts://artifact/art_2',
        root: '/repo/app/artifacts/art_2',
        prompt: 'Build a revenue dashboard',
        providerId: 'codex',
      })
    } finally {
      harness.close()
    }
  })

  it('starts empty data blank, skips empty/global binding, never steals owners, and promotes draft sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oa-builtin-bind-'))
    await writeFile(join(dir, 'daemon.json'), JSON.stringify({ url: 'http://127.0.0.1:4812', token: 'tok' }))

    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const bootById: Record<string, { empty: boolean; type: string; owner: { key: string } | null }> = {
      art_data1: { empty: true, type: 'data', owner: null },
      art_design1: { empty: true, type: 'design', owner: null },
      art_docs1: { empty: false, type: 'docs', owner: null },
      art_owned1: { empty: false, type: 'docs', owner: { key: 'operon:operon-session-99' } },
      art_draft1: { empty: false, type: 'data', owner: { key: 'operon:operon-draft-tab-1' } },
      art_raced1: { empty: false, type: 'docs', owner: null },
    }
    const fakeFetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ url, method, body })
      if (url.includes('/api/open-artifacts.artifacts.boot')) {
        const id = new URL(url).searchParams.get('id') ?? ''
        return { ok: true, status: 200, json: async () => bootById[id] }
      }
      if (url.includes('/api/open-artifacts.artifacts.blank')) {
        return { ok: true, status: 200, json: async () => ({ id: body.id }) }
      }
      if (url.includes('/api/open-artifacts.artifacts.assign')) {
        if (body.id === 'art_raced1') return { ok: false, status: 409, json: async () => ({}) }
        return { ok: true, status: 200, json: async () => ({ artifact: { id: body.id } }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }) as unknown as typeof fetch

    const harness = new OpenArtifactsHarness({ env: { OPEN_ARTIFACTS_HOME: dir }, fetchImpl: fakeFetch })
    vi.spyOn(harness, 'ensureSession').mockResolvedValue(true)

    try {
      // 1. Empty Data in a sidebar chat: blank first, then assign
      calls.length = 0
      expect(await harness.bindArtifact('open-artifacts://artifact/art_data1', 'operon-session-42')).toEqual({
        bound: true,
        session: 'operon-session-42',
      })
      expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
        'GET /api/open-artifacts.artifacts.boot',
        'POST /api/open-artifacts.artifacts.blank',
        'POST /api/open-artifacts.artifacts.assign',
      ])

      // 2. Empty Design: never bind
      calls.length = 0
      expect(await harness.bindArtifact('open-artifacts://artifact/art_design1', 'operon-session-42')).toEqual({
        bound: false,
        reason: 'empty',
      })
      expect(calls).toHaveLength(1)

      // 3. Non-empty unowned Docs: assign directly
      calls.length = 0
      expect(await harness.bindArtifact('open-artifacts://artifact/art_docs1', 'operon-session-42')).toEqual({
        bound: true,
        session: 'operon-session-42',
      })

      // 4. Owned by another chat: never steal
      calls.length = 0
      expect(await harness.bindArtifact('open-artifacts://artifact/art_owned1', 'operon-session-42')).toEqual({
        bound: false,
        reason: 'already_owned',
      })
      expect(calls).toHaveLength(1)

      // 5. Global Apps page (no session): still blanks empty Data, never binds fake session
      calls.length = 0
      expect(await harness.bindArtifact('open-artifacts://artifact/art_data1', undefined)).toEqual({
        bound: false,
        reason: 'no_session',
      })
      expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
        'GET /api/open-artifacts.artifacts.boot',
        'POST /api/open-artifacts.artifacts.blank',
      ])

      // 6. Draft promotion moves ownership from our own draft session
      calls.length = 0
      expect(
        await harness.bindArtifact('open-artifacts://artifact/art_draft1', 'operon-session-42', {
          fromDraftSession: 'operon-draft-tab-1',
        }),
      ).toEqual({
        bound: true,
        session: 'operon-session-42',
      })
      expect(calls[1].body).toEqual({
        id: 'art_draft1',
        session: 'operon:operon-session-42',
        move: true,
      })

      // 7. Draft promotion never steals another real session's artifact
      calls.length = 0
      expect(
        await harness.bindArtifact('open-artifacts://artifact/art_owned1', 'operon-session-42', {
          fromDraftSession: 'operon-draft-tab-1',
        }),
      ).toEqual({
        bound: false,
        reason: 'already_owned',
      })
      expect(calls).toHaveLength(1)

      // 8. Concurrent 409 conflict reports already_owned cleanly
      calls.length = 0
      expect(await harness.bindArtifact('open-artifacts://artifact/art_raced1', 'operon-session-42')).toEqual({
        bound: false,
        reason: 'already_owned',
      })
    } finally {
      harness.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('strips redundant localhost view_url from wake text', () => {
    const raw =
      'Please update chart 1\n---\nThe comments and requests above are the person\'s feedback on the artifact "Sales".\nArtifact root: /tmp/art_1. View it: http://127.0.0.1:4800/a/art_1.\nRead the files again.'
    expect(cleanWakeText(raw)).toBe(
      'Please update chart 1\n---\nThe comments and requests above are the person\'s feedback on the artifact "Sales".\nArtifact root: /tmp/art_1.\nRead the files again.',
    )
  })
})

describe('openArtifactsHostRoutes & host-actions', () => {
  it('routes pending actions and accepts POST answers', async () => {
    const seen: OpenArtifactsHostAction[] = []
    const unsub = subscribeOpenArtifactsActions((frame) => {
      if (frame.type === 'action') seen.push(frame.action)
    })
    const router = openArtifactsHostRoutes()
    try {
      const promise = requestOpenArtifactsAction({
        kind: 'open',
        chatId: 7,
        artifactId: 'art_1',
        url: 'open-artifacts://artifact/art_1',
      })
      expect(seen).toHaveLength(1)
      expect(pendingOpenArtifactsActions()).toHaveLength(1)

      const resp = await router.request(`/actions/${seen[0].id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ok: true, opened: true }),
      })
      expect(resp.status).toBe(200)
      expect(await promise).toEqual({ ok: true, opened: true })
      expect(answerOpenArtifactsAction(seen[0].id, { ok: true })).toBe(false)
    } finally {
      unsub()
    }
  })
})
