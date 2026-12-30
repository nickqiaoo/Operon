import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mcpToolVisible } from 'operon-agents/mcp-apps'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { OPERON_SESSION_META } from '../../../shared/mcp-apps.js'
import type { Workspace } from '../types/project.js'

let home: string
let creator: typeof import('../services/mcp-apps/creator.js')
let plugins: typeof import('../services/operon-runtime/plugins.js')
let host: typeof import('../services/mcp-apps/host.js')
let approvals: typeof import('../services/ai/host-approval-broker.js')
let router: ReturnType<typeof import('./mcp-apps.js').mcpAppRoutes>
const client = new Client({ name: 'creator-test', version: '1' })
const storage = {
  getChatMeta: (id: number) => (id === 11 || id === 22 ? { workspaceId: 1 } : undefined),
  getWorkspace: (id: number) => (id === 1 ? ({ worktreePath: home } as Workspace) : null),
}
const calls: string[] = []
const previews = new Map<string, number>()
const invoke = (name: string, id: string, args: Record<string, unknown> = {}, chatId = 11) =>
  client.callTool({ name, arguments: { id, ...args }, _meta: { [OPERON_SESSION_META]: chatId } })
const file = (id: string, path: string, chat = 11) => join(home, 'operon-apps', id + '-' + chat, path)

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'app-creator-test-')))
  vi.stubEnv('OPERON_HOME', home)
  // The data folder is reached through a link, as when someone moved it to another drive.
  await mkdir(join(home, 'moved'))
  await symlink(join(home, 'moved'), join(home, 'data'), 'junction')
  vi.stubEnv('OPERON_DATA_DIR', join(home, 'data'))
  vi.stubEnv('OPERON_DEV', '1')
  const { creatorMcpServer } = await import('./app-creator-mcp.js')
  creator = await import('../services/mcp-apps/creator.js')
  plugins = await import('../services/operon-runtime/plugins.js')
  host = await import('../services/mcp-apps/host.js')
  approvals = await import('../services/ai/host-approval-broker.js')
  router = (await import('./mcp-apps.js')).mcpAppRoutes(storage)
  const { answerAppCall, subscribeAppCalls } = await import('../services/mcp-apps/app-calls.js')
  subscribeAppCalls((frame) => {
    if (frame.type !== 'call' || !frame.call.preview) return
    const { id, chatId, preview } = frame.call
    previews.set(preview.id, chatId)
    answerAppCall(id, { ok: true, data: { status: 'ready' } })
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(a), creatorMcpServer(storage).connect(b)])
}, 20_000)

afterEach(async () => {
  approvals.resetHostApprovalBroker()
  for (const [id, chat] of previews) {
    await creator.closePreview(chat, id, creator.currentPreview(chat, id).info.runtimeName)
  }
  previews.clear()
  calls.length = 0
})

afterAll(async () => {
  // Retire MCP stdio worker processes first so Windows releases directory handles before rm().
  host?.resetAppConnections()
  await client.close()
  const { resetAppCallsForTests } = await import('../services/mcp-apps/app-calls.js')
  resetAppCallsForTests()
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 })
}, 20_000)

function approveOnce(chatId: number) {
  return approvals.attachHostApprovalStream(chatId, (event) => {
    if (event.type !== 'tool-approval-request') return
    const { approvalId, toolCall } = event
    calls.push(toolCall.toolName)
    expect(event.options?.map((o) => o.id)).toEqual(['allow-once', 'reject'])
    expect(approvals.resolveHostApproval(99, approvalId, { type: 'allow' })).toBe(false)
    expect(approvals.resolveHostApproval(chatId, approvalId, { type: 'allow-always' })).toBe(false)
    expect(approvals.resolveHostApproval(chatId, approvalId, { type: 'allow' })).toBe(true)
  })
}

it('exposes one draft tool with only the app id required', async () => {
  const { tools } = await client.listTools()
  const visible = tools.filter((tool) => mcpToolVisible(tool._meta, 'model'))
  expect(visible.map((tool) => tool.name).sort()).toEqual([
    'app_call',
    'app_create',
    'app_install',
    'app_logs',
    'app_preview',
    'app_reload',
  ])
  expect(visible.find((tool) => tool.name === 'app_create')?.inputSchema.required).toEqual(['id'])
  expect(visible.find((tool) => tool.name === 'app_logs')?.annotations?.readOnlyHint).toBe(true)
})

it('requires a name only for a new app and resumes without overwriting', async () => {
  const create = (id: string, chatId = 11) => invoke('app_create', id, { name: 'Notes' }, chatId)
  expect((await create('notes', 0)).isError).toBe(true)
  expect((await create('notes', 99)).isError).toBe(true)
  expect((await create('../escape')).isError).toBe(true)
  expect((await invoke('app_create', 'notes')).content).toMatchObject([
    { text: expect.stringMatching(/provide a name/) },
  ])
  expect((await create('notes')).structuredContent).toMatchObject({ source: 'template', resumed: false })
  await writeFile(file('notes', 'ui/app.js'), 'edited')
  expect((await invoke('app_create', 'notes')).structuredContent).toMatchObject({ source: 'draft', resumed: true })
  expect((await create('notes')).structuredContent).toMatchObject({ resumed: true })
  expect(await readFile(file('notes', 'ui/app.js'), 'utf8')).toBe('edited')
})

it('rejects links in draft paths and source files', async () => {
  await invoke('app_create', 'safe', { name: 'Safe' })
  await symlink(file('safe', ''), file('linked', ''), 'dir')
  expect((await invoke('app_create', 'linked')).isError).toBe(true)
  await symlink(file('safe', 'ui/app.js'), file('safe', 'SKILL.md'))
  expect((await invoke('app_preview', 'safe')).content).toMatchObject([{ text: expect.stringMatching(/symbolic/) }])
})

it('runs an isolated UI snapshot and rejects stale installs, stale grants and cross-chat access', async () => {
  const id = 'timer'
  await invoke('app_create', id, { name: 'Timer' })
  expect((await invoke('app_preview', id)).structuredContent).toMatchObject({ view: { status: 'ready' } })
  expect(plugins.pluginManager.get('local-timer')).toBeUndefined()
  const { draft, info } = creator.currentPreview(11, id)
  const read = (chatId: number) =>
    router.request('/' + info.runtimeName + '/resources/read', {
      method: 'POST',
      body: JSON.stringify({ uri: info.uri, chatId }),
    })
  expect((await read(22)).status).toBe(404)
  expect((await invoke('app_logs', id, {}, 22)).isError).toBe(true)
  expect((await invoke('app_logs', id)).structuredContent).toEqual({ status: 'no_backend', logs: [] })
  const { html, grant } = (await (await read(11)).json()) as { html: string; grant: string }
  expect(html).toContain('window.operon')
  expect(html).toContain('operon:preview-comments')
  expect((await invoke('app_install', id)).isError).toBe(true)
  await writeFile(file(id, 'ui/app.js'), 'console.log("changed")')
  expect((await invoke('app_logs', id)).isError).toBe(true)
  await expect(creator.installPreview(creator.currentPreview(11, id), 'button')).rejects.toThrow(/Source changed/)
  const next = await creator.previewApp(draft, 'watch')
  expect((await read(11)).status).toBe(404)
  const stale = await router.request('/' + next.runtimeName + '/tools/call', {
    method: 'POST',
    body: JSON.stringify({ uri: next.uri, grant, name: 'open_app', arguments: {}, chatId: 11 }),
  })
  expect(stale.status).toBe(403)
})

async function loggedPreview(id: string, code: string) {
  await invoke('app_create', id, { name: 'Diagnostics' })
  const manifest = JSON.parse(await readFile(file(id, 'manifest.json'), 'utf8'))
  manifest.tools = [
    { name: 'test', description: 'Run a test', inputSchema: { type: 'object' }, visibility: ['app', 'model'] },
  ]
  await writeFile(file(id, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(file(id, 'server.mjs'), code)
  approveOnce(11)
  expect((await invoke('app_preview', id)).isError).toBeFalsy()
  return creator.currentPreview(11, id)
}

it('reads the same server log for model and UI calls without running the backend to inspect it', async () => {
  const id = 'diagnostics'
  const { target, info } = await loggedPreview(
    id,
    `
    console.info('loaded')
    export async function callTool(name, args) {
      if (args.fail) throw Error('Request failed')
      console.log('user token=sample-secret')
      console.warn('attempt', 1)
      console.debug('debug')
      await new Promise(resolve => process.stderr.write('direct stderr', resolve))
      return { ok: true }
    }
  `,
  )
  const read = async (args: Record<string, unknown> = {}) => (await invoke('app_logs', id, args)).structuredContent
  expect(await read()).toEqual({ status: 'idle', logs: [] })
  expect((await invoke('app_call', id, { tool: 'test' })).structuredContent).toEqual({ ok: true })
  const { grant } = await host.readApp(target, info.uri)
  expect((await host.callApp(target, info.uri, grant, 'test', { fail: true }, undefined, 11)).isError).toBe(true)
  expect(await read()).toMatchObject({
    status: 'running',
    logs: [
      { time: expect.any(String), level: 'info', source: 'server', message: 'loaded' },
      { level: 'info', message: 'user token=[redacted]' },
      { level: 'warn', message: 'attempt 1' },
      { level: 'debug', message: 'debug' },
      { level: 'error', message: 'direct stderr' },
      { level: 'error', message: expect.stringContaining('test — Error: Request failed') },
    ],
  })
  expect(await read({ level: 'warn', limit: 1 })).toMatchObject({ logs: [{ message: 'attempt 1' }] })
  expect(await read({ limit: 1 })).toMatchObject({ logs: [{ message: expect.stringContaining('Request failed') }] })
  for (const invalid of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { level: 'invalid' }])
    expect((await invoke('app_logs', id, invalid)).isError).toBe(true)
  expect((await invoke('app_logs', id, {}, 22)).isError).toBe(true)
  expect((await invoke('app_reload', id)).isError).toBeFalsy()
  expect(await read()).toEqual({ status: 'idle', logs: [] })
  expect(calls).toEqual(['run_app_backend'])
})

it('keeps the requested tail across log rotation and excludes diagnostics from installation', async () => {
  const id = 'rotation'
  const { root } = await loggedPreview(
    id,
    `
    export function callTool() {
      console.warn('first')
      for (let i = 0; i < 300; i++) console.info(i + ' ' + 'x'.repeat(1100))
      return { ok: true }
    }
  `,
  )
  expect((await invoke('app_call', id, { tool: 'test' })).isError).toBeFalsy()
  expect(await readdir(root)).toContain('server.previous.jsonl')
  expect((await invoke('app_logs', id, { level: 'warn' })).structuredContent).toMatchObject({
    logs: [{ message: 'first' }],
  })
  const tail = (await invoke('app_logs', id, { limit: 100 })).structuredContent
  expect(tail).toHaveProperty('logs.length', 100)
  expect(tail).toHaveProperty('logs.0.message', '200 ' + 'x'.repeat(996))
  expect(tail).toHaveProperty('logs.99.message', '299 ' + 'x'.repeat(996))
  expect((await invoke('app_install', id)).isError).toBeFalsy()
  const installed = await readdir(plugins.pluginManager.get('local-rotation')!.root)
  const installedPage = await readFile(join(plugins.pluginManager.get('local-rotation')!.root, 'index.html'), 'utf8')
  expect(installedPage).not.toContain('operon:preview-comments')
  expect(installed.filter((name) => name === 'preview-logs.mjs' || name.endsWith('.jsonl'))).toEqual([])
})

it('keeps module load failures and crashes readable after the tool fails', async () => {
  const id = 'broken'
  await loggedPreview(id, "throw Error('Backend initialization failed')")
  expect((await invoke('app_call', id, { tool: 'test' })).isError).toBe(true)
  expect((await invoke('app_logs', id)).structuredContent).toMatchObject({
    status: 'error',
    logs: [{ message: expect.stringContaining('Backend initialization failed') }],
  })
  await writeFile(file(id, 'server.mjs'), 'export function callTool() { console.info("starting"); process.exit(3) }')
  expect((await invoke('app_reload', id)).isError).toBeFalsy()
  expect((await invoke('app_call', id, { tool: 'test' })).isError).toBe(true)
  expect((await invoke('app_logs', id)).structuredContent).toMatchObject({
    status: 'error',
    logs: expect.arrayContaining([
      expect.objectContaining({ message: 'Backend exited with code 3' }),
      expect.objectContaining({ level: 'error', source: 'host' }),
    ]),
  })
})

it('reads the recent tail and host timeout while a server tool is still busy', async () => {
  const id = 'slow'
  const { target } = await loggedPreview(
    id,
    `
    export async function callTool() {
      for (let i = 0; i < 32; i++) console.info('step', i)
      await new Promise(resolve => setTimeout(resolve, 800))
    }
  `,
  )
  target.config = { ...target.config, toolTimeoutMs: 150 }
  expect((await invoke('app_call', id, { tool: 'test' })).isError).toBe(true)
  const result = await invoke('app_logs', id)
  expect(result.structuredContent).toMatchObject({ status: 'running' })
  expect(result.structuredContent).toHaveProperty('logs.length', 20)
  expect((await invoke('app_logs', id, { level: 'error' })).structuredContent).toMatchObject({
    logs: [{ source: 'host', message: expect.stringMatching(/timed out|timeout/i) }],
  })
})

it('gates backend changes and installation separately, then exposes only declared tools per chat', async () => {
  const id = 'counter'
  await invoke('app_create', id, { name: 'Counter', description: 'Count items' })
  const manifest = JSON.parse(await readFile(file(id, 'manifest.json'), 'utf8'))
  manifest.tools = [
    { name: 'count', description: 'Count items', inputSchema: { type: 'object' }, visibility: ['app', 'model'] },
  ]
  await writeFile(file(id, 'manifest.json'), JSON.stringify(manifest))
  const code =
    'export function callTool(name, args, { sessionId }) { return { sessionId, pid: process.pid, n: args.n } }'
  await writeFile(file(id, 'server.mjs'), code)
  await writeFile(file(id, 'SKILL.md'), 'Use the count tool.')
  expect((await invoke('app_preview', id)).isError).toBe(true)
  const detach = approveOnce(11)
  expect((await invoke('app_preview', id)).structuredContent).toMatchObject({ tools: ['count'] })
  expect((await invoke('app_call', id, { tool: 'open_app' })).isError).toBe(true)
  expect((await invoke('app_call', id, { tool: 'count', arguments: { n: 42 } })).structuredContent).toMatchObject({
    sessionId: 11,
    n: 42,
  })
  const { draft } = creator.currentPreview(11, id)
  await writeFile(file(id, 'ui/style.css'), 'body { padding: 10px }')
  await creator.previewApp(draft, 'watch')
  await writeFile(file(id, 'server.mjs'), code + '\n')
  await expect(creator.previewApp(draft, 'watch')).rejects.toThrow(/Backend changed/)
  expect((await invoke('app_call', id, { tool: 'count' })).isError).toBe(true)
  expect((await invoke('app_reload', id)).isError).toBeFalsy()
  expect((await invoke('app_install', id)).structuredContent).toMatchObject({ version: '1.0.0' })
  detach()
  expect(calls).toEqual(['run_app_backend', 'run_app_backend', 'install_local_app'])
  expect(plugins.pluginManager.pluginSkillRoots().some((r) => r.plugin?.id === 'local-counter')).toBe(true)
  const target = plugins.pluginManager.mcpServerExports(() => false).find((t) => t.pluginId === 'local-counter')!
  const run = async (chat: number) =>
    (await host.callCatalogTool(target, 'count', {}, undefined, chat)).structuredContent as {
      pid: number
      sessionId: number
    }
  const first = await run(11)
  const other = await run(22)
  expect(other).toMatchObject({ sessionId: 22 })
  expect(first.pid).toBeTypeOf('number')
  expect(first.pid).not.toBe(other.pid)
  expect((await run(11)).pid).toBe(first.pid)
}, 15_000)

it('edits a copy, updates in place, and restores a verified previous version', async () => {
  const id = 'reader'
  await invoke('app_create', id, { name: 'Reader' })
  await writeFile(file(id, 'ui/index.html'), '<h1>My books</h1>')
  await invoke('app_preview', id)
  const original = await creator.installPreview(creator.currentPreview(11, id), 'button')
  await creator.closePreview(11, id, creator.currentPreview(11, id).info.runtimeName)
  previews.delete(id)
  await writeFile(file(id, 'ui/index.html'), '<h1>Unpublished draft</h1>')
  expect((await invoke('app_create', id)).structuredContent).toMatchObject({ source: 'draft', resumed: true })
  expect(await readFile(file(id, 'ui/index.html'), 'utf8')).toBe('<h1>Unpublished draft</h1>')
  expect((await invoke('app_create', id, {}, 22)).structuredContent).toMatchObject({
    source: 'installed',
    resumed: false,
  })
  expect(await readFile(file(id, 'ui/index.html', 22), 'utf8')).toBe('<h1>My books</h1>')
  const path = file(id, 'manifest.json', 22)
  await writeFile(path, (await readFile(path, 'utf8')).replace('1.0.0', '2.0.0'))
  await invoke('app_preview', id, {}, 22)
  expect(await creator.createdApp('local-reader')).toMatchObject({ revision: original.revision, version: '1.0.0' })
  const update = await creator.installPreview(creator.currentPreview(22, id), 'button')
  await expect(creator.restoreCreatedApp(id, original.revision)).rejects.toThrow(/No previous/)
  await expect(creator.restoreCreatedApp(id, update.revision)).resolves.toEqual({ version: '1.0.0' })
  await expect(creator.installPreview(creator.currentPreview(22, id), 'button')).rejects.toThrow(
    /Installed version changed/,
  )
})
