import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { McpOAuthService } from 'operon-agents/advanced'
import { McpAppsHost } from 'operon-agents/mcp-apps'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { isUnauthorizedLike } from './mcp-gateway.js'
import { installRefreshSingleFlight } from './oauth-refresh-single-flight.js'

/** An MCP server behind OAuth that, like Linear and Grafana, revokes a grant whose refresh token is used twice. */
let http: Server
let home = ''
let base = ''
let access = 'live'
let refreshToken = 'r1'
let refreshes: string[] = []
let revoked = false

const realFetch = globalThis.fetch

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'operon-reauth-'))
  http = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
        res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value))
      if (req.url?.startsWith('/.well-known/oauth-protected-resource'))
        return json(200, { resource: `${base}/mcp`, authorization_servers: [base] })
      if (req.url?.startsWith('/.well-known/oauth-authorization-server'))
        return json(200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        })
      if (req.url === '/token') {
        const used = new URLSearchParams(body).get('refresh_token') ?? ''
        refreshes.push(used)
        if (revoked || used !== refreshToken) {
          revoked = true
          access = randomUUID()
          return json(400, { error: 'invalid_grant' })
        }
        access = randomUUID()
        refreshToken = randomUUID()
        return json(200, { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refreshToken })
      }
      if (req.url !== '/mcp') return json(404, {})
      if (req.headers.authorization !== `Bearer ${access}`) {
        return json(
          401,
          { error: 'invalid_token' },
          {
            'www-authenticate': `Bearer error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource"`,
          },
        )
      }
      if (req.method !== 'POST') return json(405, {})
      const message = JSON.parse(body) as {
        id?: number | string
        method: string
        params?: { protocolVersion?: string }
      }
      if (message.id === undefined) return res.writeHead(202).end()
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'upstream', version: '1' },
            }
          : message.method === 'tools/list'
            ? { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] }
            : undefined
      json(200, {
        jsonrpc: '2.0',
        id: message.id,
        ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }),
      })
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  installRefreshSingleFlight()
})
afterAll(async () => {
  globalThis.fetch = realFetch
  await new Promise((resolve) => http.close(resolve))
  await rm(home, { recursive: true, force: true })
})

/** Signed in the way the Plugins page leaves it, with an access token that has since expired. */
async function signedIn(keys: string[], refresh: string) {
  const service = new McpOAuthService({ homeDir: await mkdtemp(join(home, 'grant-')), clientLabel: 'operon' })
  for (const key of keys) {
    const provider = service.getProvider(key, `${base}/mcp`)
    await provider.saveClientInformation?.(
      { client_id: 'operon', redirect_uris: ['http://127.0.0.1/callback'] },
      { issuer: base },
    )
    await provider.saveTokens(
      { access_token: 'expired', token_type: 'Bearer', refresh_token: refresh },
      { issuer: base },
    )
  }
  return new McpAppsHost({
    clientInfo: { name: 'Operon', version: '1' },
    oauthProvider: ({ key, config }) => service.getProvider(key, config.url!),
  })
}
const upstream = (key: string) => ({ key, config: { transport: 'http' as const, url: `${base}/mcp` } })

it('refreshes an expired token once for every connection that needs it', async () => {
  refreshToken = 'r1'
  const host = await signedIn(['a', 'b', 'c'], 'r1')
  try {
    const tools = await Promise.all(['a', 'b', 'c'].map((key) => host.tools(upstream(key))))
    expect(tools.map((list) => list.map((tool) => tool.name))).toEqual([['ping'], ['ping'], ['ping']])
    expect(refreshes).toEqual(['r1'])
  } finally {
    host.reset()
  }
})

it('reads a dead grant as signed out', async () => {
  refreshes = []
  const host = await signedIn(['dead'], 'used-elsewhere')
  try {
    const error = await host.tools(upstream('dead')).then(
      () => undefined,
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(Error)
    expect(isUnauthorizedLike(error)).toBe(true)
  } finally {
    host.reset()
  }
})
