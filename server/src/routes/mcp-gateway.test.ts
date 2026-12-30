import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { Hono } from 'hono'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PluginMcpServerExport } from '../services/operon-runtime/codex-plugin-apps.js'

let servers: PluginMcpServerExport[] = []
let tokensStored = false
const getProvider = vi.hoisted(() => vi.fn())
// Hoisted: the route subscribes at module load, before ordinary top-level consts exist.
const { authListeners } = vi.hoisted(() => ({ authListeners: [] as Array<(runtimeName: string) => void> }))

vi.mock('../services/operon-runtime/plugins.js', () => ({ ensurePluginsLoaded: async () => {} }))
vi.mock('../services/operon-runtime/mcp-oauth.js', () => ({
  hasMcpTokens: () => tokensStored,
  mcpOAuthService: { getProvider },
  notifyMcpAuthChanged: (runtimeName: string) => authListeners.forEach((l) => l(runtimeName)),
  onMcpAuthChanged: (listener: (runtimeName: string) => void) => {
    authListeners.push(listener)
    return () => {}
  },
}))
const mountName = (runtimeName: string) => runtimeName.replace(/[^A-Za-z0-9_]/g, '_')
vi.mock('../services/operon-runtime/plugin-mcp.js', () => ({
  pluginMcpMountName: (runtimeName: string) => mountName(runtimeName),
  findGatewayServer: (name: string) => servers.find((s) => mountName(s.runtimeName) === name),
}))

import { resetAppConnections } from '../services/mcp-apps/host.js'
import { gatewayCallerChat, mcpGatewayRoutes } from './mcp-gateway.js'
import { OPERON_SESSION_META } from '../../../shared/mcp-apps.js'
import {
  bindOpencodeCaller,
  OPENCODE_SESSION_META,
  unbindOpencodeCaller,
} from '../../../agent-runtime/src/providers/opencode/caller-identity.js'

const require = createRequire(import.meta.url)

/** A real stdio MCP server exposing `echo` and `secret`, for the gateway to proxy. */
const UPSTREAM = `
import { Server } from ${JSON.stringify(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/server/index.js')).href)}
import { StdioServerTransport } from ${JSON.stringify(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/server/stdio.js')).href)}
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/types.js')).href)}
const server = new Server({ name: 'upstream', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } })
let echoAppOnly = false
let listCount = 0
server.setRequestHandler(ListToolsRequestSchema, async () => { listCount++; return { tools: [
  { name: 'echo', _meta: { ui: { resourceUri: 'ui://echo/view', ...(echoAppOnly && { visibility: ['app'] }) }, extra: 'definition' }, inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'secret', inputSchema: { type: 'object' } },
  { name: 'app-only', inputSchema: { type: 'object' }, _meta:{ui:{visibility:['app']}} },
] } })
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.arguments?.text === 'switch visibility') {
    echoAppOnly = true
    await server.sendToolListChanged()
  }
  return {
  _meta: { extra: 'result' }, structuredContent: { source: 'upstream', listCount },
  content: [{ type: 'text', text: req.params.name + ':' + String(req.params.arguments?.text ?? '') }],
  }
})
await server.connect(new StdioServerTransport())
`

describe('mcp gateway route', () => {
  let baseUrl = ''
  let dir = ''
  let session = 0
  let rejectToken = false
  let expireNextCall = false
  let visible = true
  let close: () => Promise<void> = async () => {}

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'operon-gateway-'))
    const script = path.join(dir, 'upstream.mjs')
    await writeFile(script, UPSTREAM, 'utf8')
    servers = [
      {
        pluginId: 'acme',
        pluginName: 'Acme',
        server: 'tools',
        runtimeName: 'plugin-acme:tools',
        config: { transport: 'stdio', command: process.execPath, args: [script], blockedTools: ['secret'] },
        requiresOAuth: false,
      },
      {
        pluginId: 'acme',
        pluginName: 'Acme',
        server: 'cloud',
        runtimeName: 'plugin-acme:cloud',
        // A stdio upstream standing in for an OAuth server: `url` only feeds the token lookup.
        config: { transport: 'stdio', command: process.execPath, args: [script], url: 'https://cloud.test/mcp' },
        requiresOAuth: true,
      },
    ]
    const app = new Hono()
    app.post('/refresh-token', async (c) => {
      const body = new URLSearchParams(await c.req.text())
      if (body.get('grant_type') !== 'refresh_token' || body.get('refresh_token') !== 'fixture-refresh') {
        return c.json({ error: 'invalid_grant' }, 400)
      }
      return c.json({ access_token: 'fresh', token_type: 'Bearer' })
    })
    app.post('/session-upstream', async (c) => {
      if (c.req.header('Authorization') === 'Bearer stale') return c.text('Unauthorized', 401)
      if (rejectToken) return c.text('Unauthorized', 401)
      const msg = await c.req.json()
      const reply = (result: unknown) => c.json({ jsonrpc: '2.0', id: msg.id, result })
      if (msg.method === 'initialize') {
        c.header('mcp-session-id', String(++session))
        return reply({
          protocolVersion: msg.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'stateful', version: '1' },
        })
      }
      if (msg.method === 'notifications/initialized') return c.body(null, 202)
      if (msg.method === 'tools/list')
        return reply({ tools: visible ? [{ name: 'read', inputSchema: { type: 'object' } }] : [] })
      if (msg.method === 'tools/call' && expireNextCall) {
        expireNextCall = false
        return c.text('Session expired', 404)
      }
      return reply({ content: [{ type: 'text', text: 'ok' }] })
    })
    app.get('/session-upstream', (c) => c.body(null, 405))
    app.route('/api/mcp-gateway', mcpGatewayRoutes())
    const httpServer = serve({ fetch: app.fetch, port: 0 })
    await new Promise<void>((resolve) => (httpServer.listening ? resolve() : httpServer.once('listening', resolve)))
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/api/mcp-gateway`
    close = () => new Promise<void>((resolve) => httpServer.close(() => resolve()))
  })

  afterAll(async () => {
    resetAppConnections()
    servers = []
    await close()
    await rm(dir, { recursive: true, force: true })
  })

  async function client(name: string): Promise<Client> {
    const c = new Client({ name: 'test', version: '1.0.0' })
    await c.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/${name}`)))
    return c
  }

  it('proxies tools/list and tools/call to the upstream, applying the tool filter', async () => {
    const c = await client('plugin_acme_tools')
    const { tools } = await c.listTools()
    expect(tools.map((t) => t.name)).toEqual(['echo'])
    expect(tools[0]._meta).toEqual({ ui: { resourceUri: 'ui://echo/view' }, extra: 'definition' })
    const result = await c.callTool({ name: 'echo', arguments: { text: 'hi' } })
    expect(result._meta).toEqual({ extra: 'result' })
    expect(result.structuredContent).toEqual({ source: 'upstream', listCount: 1 })
    expect(result.content).toEqual([{ type: 'text', text: 'echo:hi' }])
    const blocked = await c.callTool({ name: 'secret', arguments: {} })
    expect(blocked.isError).toBe(true)
    expect((await c.callTool({ name: 'app-only' })).isError).toBe(true)
    const second = await c.callTool({ name: 'echo', arguments: { text: 'switch visibility' } })
    expect(second.structuredContent).toEqual({ source: 'upstream', listCount: 1 })
    expect((await c.listTools()).tools).toEqual([])
    expect((await c.callTool({ name: 'echo' })).isError).toBe(true)
    await c.close()
  })

  it('initializes a not-yet-signed-in server and offers connect_required instead of failing', async () => {
    tokensStored = false
    const c = await client('plugin_acme_cloud')
    const { tools } = await c.listTools()
    expect(tools.map((t) => t.name)).toEqual(['connect_required'])
    const result = await c.callTool({ name: 'connect_required', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toMatch(/Operon → Plugins/)
    await c.close()
  })

  it('pushes tools/list_changed on sign-in so the same session picks up the real tools', async () => {
    tokensStored = false
    // connect() starts the standalone GET in the background. A tools/list POST
    // can finish before that stream exists, losing the one-shot notification.
    let onStreamOpen!: (status: number) => void
    const streamStatus = new Promise<number>((resolve) => {
      onStreamOpen = resolve
    })
    const c = new Client({ name: 'test', version: '1.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/plugin_acme_cloud`), {
      async fetch(url, init) {
        const response = await fetch(url, init)
        if (init?.method === 'GET') onStreamOpen(response.status)
        return response
      },
    })
    try {
      await c.connect(transport)
      expect(await streamStatus).toBe(200)
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['connect_required'])
      const changed = new Promise<void>((resolve) => {
        c.setNotificationHandler(ToolListChangedNotificationSchema, async () => resolve())
      })

      tokensStored = true
      authListeners.forEach((listener) => listener('plugin-acme:cloud'))
      await changed

      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['echo', 'secret'])
    } finally {
      tokensStored = false
      await c.close()
    }
  })

  it('refreshes an expired OAuth access token and uses the replacement on a read call', async () => {
    tokensStored = true
    const origin = new URL(baseUrl).origin
    const url = origin + '/session-upstream'
    let tokens = { access_token: 'stale', refresh_token: 'fixture-refresh', token_type: 'Bearer', issuer: origin }
    const saveTokens = vi.fn((next: typeof tokens) => {
      tokens = next
    })
    getProvider.mockReturnValue({
      redirectUrl: new URL('/callback', origin),
      clientMetadata: { redirect_uris: [origin + '/callback'] },
      clientInformation: () => ({ client_id: 'fixture' }),
      tokens: () => tokens,
      saveTokens,
      discoveryState: () => ({
        authorizationServerUrl: origin,
        resourceMetadata: { resource: url },
        authorizationServerMetadata: { token_endpoint: origin + '/refresh-token' },
      }),
    })
    servers.push({
      ...servers[1],
      server: 'refresh',
      runtimeName: 'plugin-acme:refresh',
      config: { transport: 'http', url },
    })
    const c = await client('plugin_acme_refresh')
    try {
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['read'])
      expect(saveTokens).toHaveBeenCalledOnce()
      expect(tokens.access_token).toBe('fresh')
      expect((await c.callTool({ name: 'read' })).content).toEqual([{ type: 'text', text: 'ok' }])
    } finally {
      await c.close()
      tokensStored = false
    }
  })

  it('reinitializes an expired HTTP session, rechecks visibility and surfaces a rejected grant', async () => {
    tokensStored = true
    session = 0
    servers.push({
      ...servers[1],
      server: 'stateful',
      runtimeName: 'plugin-acme:stateful',
      config: {
        transport: 'http',
        url: new URL('/session-upstream', baseUrl).href,
        headers: { Authorization: 'Bearer fixture' },
      },
    })
    const c = await client('plugin_acme_stateful')
    try {
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['read'])
      expireNextCall = true
      expect((await c.callTool({ name: 'read' })).content).toEqual([{ type: 'text', text: 'ok' }])
      expect(session).toBe(2)
      expireNextCall = true
      visible = false
      expect((await c.callTool({ name: 'read' })).isError).toBe(true)
      expect(session).toBe(3)
      visible = true
      authListeners.forEach((listener) => listener('plugin-acme:stateful'))
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['read'])
      rejectToken = true
      expect((await c.callTool({ name: 'read' })).isError).toBe(true)
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['connect_required'])
    } finally {
      await c.close()
      tokensStored = false
    }
  })

  it('404s names that are not gateway-routed plugin servers', async () => {
    const res = await fetch(`${baseUrl}/plugin_other_x`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(404)
  })
})

describe('gatewayCallerChat', () => {
  it('prefers URL chatId over OpenCode session metadata and resolves bound sessions otherwise', () => {
    bindOpencodeCaller('oc-1', '42')
    try {
      expect(gatewayCallerChat(7, { [OPENCODE_SESSION_META]: 'oc-1' })).toBe(7)
      expect(gatewayCallerChat(undefined, { [OPENCODE_SESSION_META]: 'oc-1' })).toBe(42)
      expect(gatewayCallerChat(undefined, { [OPENCODE_SESSION_META]: 'unbound' })).toBeUndefined()
      expect(gatewayCallerChat(undefined, { [OPERON_SESSION_META]: 9 })).toBe(9)
      expect(gatewayCallerChat(3, { [OPERON_SESSION_META]: 9 })).toBe(3)
      expect(gatewayCallerChat(undefined, { [OPERON_SESSION_META]: '9' })).toBeUndefined()
      expect(gatewayCallerChat(undefined, { [OPERON_SESSION_META]: 0 })).toBeUndefined()
      expect(gatewayCallerChat(undefined, null)).toBeUndefined()
      expect(gatewayCallerChat(undefined, 'not-an-object')).toBeUndefined()
    } finally {
      unbindOpencodeCaller('oc-1', '42')
    }
  })
})
