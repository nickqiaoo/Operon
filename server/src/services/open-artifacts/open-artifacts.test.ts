import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type {
  OpenArtifactsHostAction,
  OpenArtifactsHostResult,
  OpenArtifactsView,
} from '../../../../shared/open-artifacts.js'
import { OpenArtifactsHarness, cleanWakeText } from './harness.js'
import {
  OPEN_ARTIFACTS_NO_WINDOW,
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
  callerChatId,
  enhanceInstructions,
  enhanceResourceReadResult,
  enhanceResourcesListResult,
  enhanceToolsListResult,
  extractMentionItems,
  stopStaleDaemonIfNeeded,
  withCaller,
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

  it('calls upstream as one Operon session, with the project of the calling chat', () => {
    expect(callerChatId({ 'operon/sessionId': 7 })).toBe(7)
    expect(callerChatId({ 'operon/sessionId': 'x' })).toBeUndefined()
    expect(callerChatId(undefined)).toBeUndefined()
    // Codex names its own thread; that must not become a second session.
    expect(
      withCaller(
        { name: 'Artifact', _meta: { threadId: 't', sessionId: 'x' } },
        { session: 'operon-app-1', workspace: '/repo' },
      ),
    ).toEqual({ name: 'Artifact', _meta: { threadId: 't', sessionId: 'operon-app-1', workspace: '/repo' } })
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

  it('injects the view enhancement and preserves loopbackNetwork permission', () => {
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
    expect(html).toContain('operon/contextKey')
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
      const badFetch = (async () => ({
        ok: false,
        status: 404,
        body: { cancel: async () => {} },
      })) as unknown as typeof fetch

      expect(await stopStaleDaemonIfNeeded('open-artifacts.mjs', { OPEN_ARTIFACTS_HOME: dir }, okFetch, stop)).toBe(
        false,
      )
      expect(stop).not.toHaveBeenCalled()

      expect(await stopStaleDaemonIfNeeded('open-artifacts.mjs', { OPEN_ARTIFACTS_HOME: dir }, badFetch, stop)).toBe(
        true,
      )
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

type Rpc = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown }

/** A stand-in for the Open Artifacts daemon: its HTTP API and its `/__harness` socket. */
async function fakeDaemon(home: string) {
  const artifacts: Record<string, { empty?: boolean; type?: string; title?: string; root?: string; owner?: string }> =
    {}
  const calls: Rpc[] = []
  const posts: Array<{ route: string; body: Record<string, unknown> }> = []
  const contexts: Record<string, Record<string, unknown>> = {}
  let inbox: unknown[] = []
  const sockets = new Set<WebSocket>()
  const http = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = url.pathname.replace('/api/open-artifacts.', '')
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      const found = artifacts[String(body.id ?? url.searchParams.get('id'))]
      if (req.method === 'POST') {
        posts.push({ route, body })
        if (route === 'artifacts.assign') found.owner = String(body.session)
        if (route === 'artifacts.blank') found.empty = false
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ...found, owner: found?.owner ? { key: found.owner } : null }))
    })
  })
  const wss = new WebSocketServer({ server: http, path: '/__harness' })
  wss.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('message', (data) => {
      const msg = JSON.parse(String(data)) as Rpc
      calls.push(msg)
      if (!msg.method) return
      const result =
        msg.method === 'session.attach'
          ? { inbox: inbox.splice(0) }
          : msg.method === 'view.context'
            ? { context: contexts[String(msg.params?.url)] ?? null }
            : {}
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const port = (http.address() as AddressInfo).port
  await writeFile(join(home, 'daemon.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token: 'tok' }))
  return {
    artifacts,
    posts,
    contexts,
    sent: (method: string) => calls.filter((call) => call.method === method).map((call) => call.params ?? {}),
    setInbox: (items: unknown[]) => {
      inbox = items
    },
    emit: (event: Record<string, unknown>) => {
      for (const socket of sockets) socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: event }))
    },
    drop: () => {
      for (const socket of sockets) socket.terminate()
    },
    close: async () => {
      for (const socket of sockets) socket.terminate()
      wss.close()
      await new Promise((resolve) => http.close(resolve))
    },
  }
}

const artifactUrl = (id: string) => `open-artifacts://artifact/${id}`

describe('built-in OpenArtifactsHarness', () => {
  let home = ''
  let daemon: Awaited<ReturnType<typeof fakeDaemon>> | undefined
  let harness: OpenArtifactsHarness | undefined
  const actions: Array<Record<string, unknown>> = []
  const views: OpenArtifactsView[] = []
  let answer: OpenArtifactsHostResult = { ok: true, opened: true }

  const start = (options: ConstructorParameters<typeof OpenArtifactsHarness>[0] = {}) => {
    harness = new OpenArtifactsHarness({
      env: { OPEN_ARTIFACTS_HOME: home },
      session: 'operon-app-test',
      retryDelaysMs: [20, 40, 80, 160],
      requestAction: (async (input: Record<string, unknown>) => {
        actions.push(input)
        return answer
      }) as typeof requestOpenArtifactsAction,
      publishView: (view) => {
        views.push(view)
      },
      ...options,
    })
    return harness
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'oa-harness-'))
    actions.length = 0
    views.length = 0
    answer = { ok: true, opened: true }
  })
  afterEach(async () => {
    harness?.close()
    await daemon?.close()
    daemon = undefined
    await rm(home, { recursive: true, force: true })
  })

  it('connects once the daemon starts, even after earlier tries found none', async () => {
    const h = start({ retryDelaysMs: [] })
    expect(await h.ensureConnected()).toBe(false)
    daemon = await fakeDaemon(home)
    expect(await h.ensureConnected()).toBe(true)
  })

  it('retries on its own, and reconnects and attaches again after the daemon drops it', async () => {
    const h = start()
    expect(await h.ensureConnected()).toBe(false)
    daemon = await fakeDaemon(home)
    await vi.waitFor(() => expect(daemon!.sent('session.attach')).toHaveLength(1))
    daemon.drop()
    await vi.waitFor(() => expect(daemon!.sent('session.attach')).toHaveLength(2))
    expect(daemon.sent('session.attach').map((params) => params.session)).toEqual([
      'operon-app-test',
      'operon-app-test',
    ])
  })

  it('is one session with no chat picker, named in the interface language', async () => {
    daemon = await fakeDaemon(home)
    daemon.artifacts.art_1 = { type: 'docs' }
    const h = start()
    await h.bindArtifact(artifactUrl('art_1'), { chatId: 1, panel: true, locale: 'en' })
    await h.bindArtifact(artifactUrl('art_1'), { chatId: 2, panel: true, locale: 'zh-CN' })
    await vi.waitFor(() => expect(daemon!.sent('hello')).toHaveLength(2))
    const caps = daemon.sent('hello').map((params) => params.caps as Record<string, unknown>)
    expect(caps.map((c) => c.agentName)).toEqual(['this chat', '当前对话'])
    expect(caps[0]).not.toHaveProperty('sessions')
    expect(new Set(daemon.sent('session.attach').map((params) => params.session))).toEqual(new Set(['operon-app-test']))
  })

  it('uses the language a window reported before any page opened', async () => {
    daemon = await fakeDaemon(home)
    const h = start()
    h.setLocale('zh-CN')
    await h.ensureConnected()
    const caps = daemon.sent('hello').map((params) => params.caps as Record<string, unknown>)
    expect(caps.map((c) => c.agentName)).toEqual(['当前对话'])
  })

  it('takes over artifacts opened beside a chat, and leaves empty ones and other tools’ alone elsewhere', async () => {
    daemon = await fakeDaemon(home)
    Object.assign(daemon.artifacts, {
      art_new: { type: 'docs' },
      art_draft: { type: 'docs', owner: 'operon:operon-draft-chat:old' },
      art_other: { type: 'docs', owner: 'claude-code:abc' },
      art_empty: { type: 'design', empty: true },
      art_data: { type: 'data', empty: true },
      art_mine: { type: 'docs', owner: 'operon:operon-app-test' },
    })
    const h = start()
    const bind = (id: string, panel: boolean) => h.bindArtifact(artifactUrl(id), { panel })
    expect(await bind('art_new', true)).toEqual({ bound: true })
    expect(await bind('art_other', false)).toEqual({ bound: false, reason: 'other_tool' })
    expect(await bind('art_draft', false)).toEqual({ bound: true })
    expect(await bind('art_other', true)).toEqual({ bound: true })
    expect(await bind('art_empty', true)).toEqual({ bound: false, reason: 'empty' })
    expect(await bind('art_data', true)).toEqual({ bound: true })
    expect(await bind('art_mine', true)).toEqual({ bound: true })
    const session = 'operon:operon-app-test'
    expect(daemon.posts).toEqual([
      { route: 'artifacts.assign', body: { id: 'art_new', session } },
      { route: 'artifacts.assign', body: { id: 'art_draft', session, move: true } },
      { route: 'artifacts.assign', body: { id: 'art_other', session, move: true } },
      { route: 'artifacts.blank', body: { id: 'art_data' } },
      { route: 'artifacts.assign', body: { id: 'art_data', session } },
    ])
    expect(await h.bindArtifact('https://example.com')).toEqual({ bound: false, reason: 'invalid_url' })
  })

  it('passes on messages with the chat that last had the artifact, and marks old ones', async () => {
    daemon = await fakeDaemon(home)
    daemon.artifacts.art_1 = { type: 'docs', root: '/repo/app/doc' }
    daemon.setInbox([{ text: 'written last week', artifactId: 'art_1', at: '2020-01-01T00:00:00Z' }])
    const h = start({
      storage: {
        getChatMeta: (id) =>
          id === 42 ? ({ id: 42, title: 'Fix Deck', workspaceId: 5, providerId: 'codex' } as never) : undefined,
      },
      subscribeTurnStatus: () => () => {},
    })
    const lastChat = { chatId: 42, workspaceId: 5, chatTitle: 'Fix Deck', providerId: 'codex' }
    await h.bindArtifact(artifactUrl('art_1'), { chatId: 42, panel: true })
    expect(actions[0]).toMatchObject({ kind: 'wake', text: 'written last week', stale: true })

    answer = { ok: true, status: 'delivered' }
    expect(
      await h.handleDaemonCall('wake.deliver', { session: 'whichever', text: 'hi', artifact: artifactUrl('art_1') }),
    ).toEqual({ status: 'delivered' })
    expect(actions[1]).toEqual({ kind: 'wake', text: 'hi', artifactId: 'art_1', root: '/repo/app/doc', lastChat })

    // Sent before the artifact changed hands: upstream says when, in a line meant for agents.
    await h.handleDaemonCall('wake.deliver', {
      text: '[Open Artifacts] It is yours now. It was sent at 2020-01-01 10:00 UTC, 900 days ago: check it.\n\nold note',
      artifactId: 'art_1',
    })
    expect(actions[2]).toMatchObject({ text: 'old note', stale: true })

    // A deleted chat is not a place to send anything.
    h.noteToolCall(7, { url: artifactUrl('art_9') }).done()
    await h.handleDaemonCall('wake.deliver', { text: 'hello', artifactId: 'art_9' })
    expect(actions[3]).toEqual({ kind: 'wake', text: 'hello', artifactId: 'art_9' })
  })

  it('keeps messages that arrive while no window is open', async () => {
    daemon = await fakeDaemon(home)
    const h = start()
    answer = { ok: false, error: OPEN_ARTIFACTS_NO_WINDOW }
    expect(await h.handleDaemonCall('wake.deliver', { text: 'hi', artifactId: 'art_1' })).toEqual({ status: 'drafted' })
    answer = { ok: true }
    h.windowConnected()
    h.windowConnected()
    await vi.waitFor(() => expect(actions).toHaveLength(2))
    expect(actions[1]).toEqual({ kind: 'wake', text: 'hi', artifactId: 'art_1' })
  })

  it('opens an artifact beside the chat that made it, even when several chats are working', async () => {
    const h = start()
    const open = (id: string) => h.handleDaemonCall('host.open', { url: artifactUrl(id) })
    const first = h.noteToolCall(1, { action: 'create' })
    expect(await open('art_a')).toEqual({ opened: true })
    expect(actions.at(-1)).toEqual({ kind: 'open', artifactId: 'art_a', lastChat: { chatId: 1 } })

    const second = h.noteToolCall(2, { action: 'create' })
    expect(await open('art_b')).toEqual({ opened: true })
    expect(actions).toHaveLength(1)
    h.noteToolCall(3, { action: 'list' }).done({ text: artifactUrl('art_b') })
    first.done({ text: 'failed' })
    expect(actions).toHaveLength(1)
    second.done({ content: [{ type: 'text', text: `Made ${artifactUrl('art_b')}` }] })
    expect(actions.at(-1)).toEqual({ kind: 'open', artifactId: 'art_b', lastChat: { chatId: 2 } })

    await open('art_c')
    expect(actions.at(-1)).toEqual({ kind: 'open', artifactId: 'art_c' })
  })

  it('says it is working only while a chat with an artifact is', async () => {
    daemon = await fakeDaemon(home)
    daemon.artifacts.art_1 = { type: 'docs' }
    const h = start()
    await h.bindArtifact(artifactUrl('art_1'), { chatId: 1, panel: true })
    const turn = (chatId: number, active: boolean) =>
      h.handleChatTurnStatus({ chatId, active, turnId: null, startedAt: null })
    turn(2, true)
    turn(1, true)
    turn(2, false)
    turn(1, false)
    await vi.waitFor(() =>
      expect(daemon!.sent('session.status').map((params) => params.status)).toEqual(['running', 'idle']),
    )
  })

  it('reads what is selected in open artifacts, with the words of a document’s blocks', async () => {
    daemon = await fakeDaemon(home)
    await mkdir(join(home, 'doc/tabs'), { recursive: true })
    await writeFile(
      join(home, 'doc/tabs/t1.json'),
      JSON.stringify({
        blocks: [
          {
            id: 'b1',
            inline: [
              { id: 'i', text: 'Hello ' },
              { id: 'j', text: 'world' },
            ],
          },
        ],
      }),
    )
    daemon.artifacts.art_1 = { type: 'docs', title: 'Notes', root: home, empty: true }
    const h = start()
    expect(await h.bindArtifact(artifactUrl('art_1'), { panel: true })).toEqual({ bound: false, reason: 'empty' })

    // Written in since: the next event connects it.
    daemon.artifacts.art_1.empty = false
    daemon.contexts[artifactUrl('art_1')] = { tab: 't1', selected: ['b1'], range: 'b1:0-5' }
    daemon.emit({ type: 'view/context', id: 'art_1' })
    daemon.emit({ type: 'view/context', id: 'art_unopened' })
    await vi.waitFor(() => expect(views).toHaveLength(1))
    expect(views[0]).toEqual({
      url: artifactUrl('art_1'),
      title: 'Notes',
      type: 'docs',
      root: home,
      context: { tab: 't1', selected: ['b1'], range: 'b1:0-5' },
      excerpt: 'Hello',
    })
    daemon.contexts[artifactUrl('art_1')] = { tab: 't1', selected: ['b1'] }
    daemon.emit({ type: 'view/context', id: 'art_1' })
    await vi.waitFor(() => expect(views[1]?.excerpt).toBe('Hello world'))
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
        artifactId: 'art_1',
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
