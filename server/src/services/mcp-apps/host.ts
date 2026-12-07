import { bindElicitation, callWithForms } from './forms.js'
import manifest from '../../../../package.json' with { type: 'json' }
import { createHmac, randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  CallToolResultSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { diagnoseRunAsNode } from '../operon-runtime/plugin-launch.js'
import {
  DEFAULT_MCP_STARTUP_TIMEOUT_MS,
  withTimeout,
  isTerminalTransportError,
  mcpOAuthSettings,
  qualifyMcpToolName,
} from 'operon-agents/mcp'
import {
  OPERON_CHAT_META,
  appResourceUri,
  record,
  toolVisible,
  type AppEntrypoint,
  type AppDisplayModes,
  type McpAppInfo,
} from '../../../../shared/mcp-apps.js'
import { isBuiltinCanvasTarget } from '../operon-runtime/builtin-canvas.js'
import type { PluginMcpServerExport } from '../operon-runtime/codex-plugin-apps.js'
import { hasMcpTokens, mcpOAuthService, onMcpAuthChanged } from '../operon-runtime/mcp-oauth.js'

type Target = PluginMcpServerExport
const secret = randomBytes(32)
const mime = 'text/html;profile=mcp-app'
const ui = { mimeTypes: [mime] }
async function open(target: Target, chatId?: number) {
  const { config, runtimeName } = target
  const client = new Client(
    { name: 'Operon', version: manifest.version },
    {
      capabilities: {
        ...(chatId && { elicitation: { form: {} } }),
        extensions: { 'io.modelcontextprotocol/ui': ui, ...(chatId && { 'openai/elicitation': { form: {} } }) },
        experimental: { 'io.modelcontextprotocol/ui': ui },
      },
    },
  )
  if (chatId) bindElicitation(client, chatId)
  const startupTimeout = config.startupTimeoutMs ?? DEFAULT_MCP_STARTUP_TIMEOUT_MS
  const connect = (transport: StdioClientTransport | StreamableHTTPClientTransport) =>
    withTimeout(client.connect(transport, { timeout: startupTimeout }), startupTimeout, runtimeName, () => {
      void transport.close().catch(() => {})
    })
  if (config.transport === 'stdio') {
    if (!config.command) throw Error('Missing plugin command')
    const transport = new StdioClientTransport({
      command: config.command,
      args: config.args,
      cwd: config.cwd,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
        ...config.env,
      },
    })
    await connect(transport).catch(async (error) => {
      await transport.close()
      await diagnoseRunAsNode(config, runtimeName)
      throw error
    })
  } else {
    if (!config.url) throw Error('Missing plugin URL')
    const headers = new Headers(config.headers)
    const token = config.bearerTokenEnvVar && process.env[config.bearerTokenEnvVar]
    if (config.bearerTokenEnvVar && !token) throw Error('Missing plugin bearer token')
    if (token) headers.set('Authorization', 'Bearer ' + token)
    const authProvider =
      !token && config.headers === undefined && hasMcpTokens(runtimeName, config.url)
        ? mcpOAuthService.getProvider(runtimeName, config.url, mcpOAuthSettings(config))
        : undefined
    const transport = new StreamableHTTPClientTransport(new URL(config.url), { authProvider, requestInit: { headers } })
    await connect(transport).catch(async (error) => {
      await transport.close()
      throw error
    })
  }
  return client
}

export function toolAllowed(target: Target, name: string) {
  return (
    !target.config.blockedTools?.includes(name) &&
    (target.config.allowedTools === undefined || target.config.allowedTools.includes(name))
  )
}

async function pages<T>(list: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>) {
  const items: T[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await list(cursor)
    items.push(...page.items)
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw Error('Repeated discovery cursor')
    if (cursor) seen.add(cursor)
  } while (cursor)
  return items
}

async function discover(client: Client, target: Target) {
  const caps = client.getServerCapabilities() ?? {}
  const [toolList, resourceList] = await Promise.allSettled([
    catalogTools(target),
    caps.resources
      ? pages(async (cursor) => {
          const r = await client.listResources({ cursor })
          return { items: r.resources, nextCursor: r.nextCursor }
        })
      : [],
  ])
  // A read-only UI server may implement resources/read without resources/list.
  // A failed inventory must never turn an unknown server into a direct mount.
  const incomplete = toolList.status === 'rejected' || resourceList.status === 'rejected'
  const tools = toolList.status === 'fulfilled' ? toolList.value : []
  const resources = resourceList.status === 'fulfilled' ? resourceList.value : []
  const allowed = tools.filter((t) => toolAllowed(target, t.name))
  const entries = allowed.flatMap((t) => {
    const uri = appResourceUri(t._meta)
    return uri
      ? [{ name: t.name, uri, qualifiedName: qualifyMcpToolName(target.runtimeName, t.name), _meta: t._meta }]
      : []
  })
  const uris = [
    ...new Set([
      ...entries.map((t) => t.uri),
      ...resources.filter((r) => r.uri.startsWith('ui://') && (!r.mimeType || r.mimeType === mime)).map((r) => r.uri),
    ]),
  ]
  const entrypoints: AppEntrypoint[] = []
  for (const tool of entries) {
    const declared = record(tool._meta?.['openai/ui'])?.entrypoints
    if (!Array.isArray(declared)) continue
    for (const value of declared) {
      const entry = record(value)
      if (entry?.type === 'global' || entry?.type === 'thread') {
        entrypoints.push({ tool: tool.name, uri: tool.uri, type: entry.type })
      } else if (entry?.type === 'file' && Array.isArray(entry.extensions)) {
        entrypoints.push({
          tool: tool.name,
          uri: tool.uri,
          type: 'file',
          extensions: entry.extensions.filter((x): x is string => typeof x === 'string'),
        })
      }
    }
  }
  const displayModes: Record<string, AppDisplayModes> = {}
  const extensions = { ...caps.experimental, ...caps.extensions }
  const app =
    uris.length > 0 ||
    tools.some((t) => !toolVisible(t._meta, 'model')) ||
    Object.keys(extensions).some((name) => name === 'io.modelcontextprotocol/ui' || name.startsWith('openai/'))
  return { entries, uris, allowed, caps, resources, entrypoints, displayModes, extensions, app, incomplete }
}

type Catalog = Awaited<ReturnType<typeof discover>>
interface Connection {
  fingerprint: string
  ready: Promise<Client>
  active: number
  idle?: ReturnType<typeof setTimeout>
  keepAlive?: ReturnType<typeof setTimeout>
}
const pool = new Map<string, Connection>()
interface CachedCatalog {
  fingerprint: string
  pending: Promise<Catalog>
  app?: boolean
}
const catalogs = new Map<string, CachedCatalog>()
// Gateway calls need only the tool inventory, including when UI resources cannot be read.
const inventories = new Map<string, { fingerprint: string; pending: Promise<Tool[]> }>()

export function catalogTools(target: Target): Promise<Tool[]> {
  const key = target.runtimeName
  const fingerprint = JSON.stringify(target.config)
  const cached = inventories.get(key)
  if (cached?.fingerprint === fingerprint) return cached.pending
  const pending = withClient(target, async (client) => {
    if (!client.getServerCapabilities()?.tools) return []
    return pages(async (cursor) => {
      const result = await client.listTools({ cursor })
      return { items: result.tools, nextCursor: result.nextCursor }
    })
  })
  const entry = { fingerprint, pending }
  inventories.set(key, entry)
  void pending.catch(() => {
    if (inventories.get(key) === entry) inventories.delete(key)
  })
  return pending
}

/** Use the inventory client so notifications from a stateful stdio tool reach its own catalog. */
export function callCatalogTool(
  target: Target,
  name: string,
  args: Record<string, unknown> | null,
  signal?: AbortSignal,
  chatId?: number,
) {
  const scope = appClassification(target) === true ? chatId : undefined
  return withClient(
    target,
    async (client) => {
      // Repeat this check on a fresh inventory if an expired session needs reinitialization.
      const tools = await catalogTools(target)
      if (!tools.some((tool) => tool.name === name && toolAllowed(target, name) && toolVisible(tool._meta, 'model'))) {
        return {
          content: [{ type: 'text', text: `Tool "${name}" is not available on ${target.server}.` }],
          isError: true,
        }
      }
      const meta = chatId && isBuiltinCanvasTarget(target.config) ? { [OPERON_CHAT_META]: chatId } : undefined
      if (scope)
        return callWithForms(client, scope, name, args ?? {}, { signal, timeout: target.config.toolTimeoutMs }, meta)
      return client.callTool(
        { name, ...(args !== null && { arguments: args }), ...(meta && { _meta: meta }) },
        undefined,
        {
          signal,
          timeout: target.config.toolTimeoutMs,
        },
      )
    },
    true,
    scope,
  )
}

export function probeCatalogGrant(target: Target) {
  // Explicit sign-in checks must reach the provider, even with a warm inventory.
  return withClient(target, (client) => client.listTools())
}

export function appClassification(target: Target) {
  const cached = catalogs.get(target.runtimeName)
  return cached?.fingerprint === JSON.stringify(target.config) ? cached.app : undefined
}

function retire(key: string, entry: Connection) {
  if (pool.get(key) === entry) pool.delete(key)
  clearTimeout(entry.idle)
  clearTimeout(entry.keepAlive)
  if (!entry.active)
    void entry.ready
      .then((c) => {
        c.onclose = undefined
        return c.close()
      })
      .catch(() => {})
}

export function resetAppConnections() {
  inventories.clear()
  catalogs.clear()
  for (const [key, entry] of pool) retire(key, entry)
}

export function invalidateServerCatalog(key: string) {
  inventories.delete(key)
  catalogs.delete(key)
  for (const [k, entry] of pool) if (k === key || k.startsWith(key + '\0')) retire(k, entry)
}
onMcpAuthChanged(invalidateServerCatalog)

async function withClient<T>(
  target: Target,
  fn: (client: Client) => Promise<T>,
  retryExpired = true,
  chatId?: number,
): Promise<T> {
  const key = chatId ? target.runtimeName + '\0' + chatId : target.runtimeName
  const fingerprint = JSON.stringify(target.config)
  let entry = pool.get(key)
  if (entry && entry.fingerprint !== fingerprint) {
    retire(key, entry)
    entry = undefined
  }
  if (!entry) {
    const current: Connection = { fingerprint, ready: open(target, chatId), active: 0 }
    entry = current
    pool.set(key, current)
    void current.ready
      .then((c) => {
        const disconnected = () => {
          if (pool.get(key) === current) invalidateServerCatalog(target.runtimeName)
        }
        c.onclose = disconnected
        c.onerror = (error) => {
          if (target.config.transport === 'http' && isTerminalTransportError(error)) disconnected()
        }
        const interval = target.config.keepAliveIntervalMs
        if (interval !== undefined) {
          const schedulePing = () => {
            if (pool.get(key) !== current) return
            current.keepAlive = setTimeout(() => {
              void c.ping({ timeout: target.config.keepAliveTimeoutMs }).then(schedulePing, disconnected)
            }, interval).unref()
          }
          schedulePing()
        }
        const changed = () => {
          if (pool.get(key) === current) catalogs.delete(target.runtimeName)
        }
        c.setNotificationHandler(ResourceListChangedNotificationSchema, changed)
        c.setNotificationHandler(ToolListChangedNotificationSchema, () => {
          if (pool.get(key) === current) inventories.delete(target.runtimeName)
          changed()
        })
      })
      .catch(() => retire(key, current))
  }
  clearTimeout(entry.idle)
  entry.active++
  try {
    const client = await entry.ready
    try {
      return await fn(client)
    } catch (error) {
      if (!(
        client.transport instanceof StreamableHTTPClientTransport &&
        client.transport.sessionId &&
        error instanceof StreamableHTTPError &&
        error.code === 404
      ))
        throw error
      if (pool.get(key) === entry) invalidateServerCatalog(target.runtimeName)
      if (!retryExpired) throw error
      return withClient(target, fn, false, chatId)
    }
  } finally {
    if (--entry.active === 0) {
      const current = entry
      if (pool.get(key) !== current) retire(key, current)
      else current.idle = setTimeout(() => retire(key, current), 60000).unref()
    }
  }
}

function catalogFor(target: Target): Promise<Catalog> {
  const key = target.runtimeName
  const fingerprint = JSON.stringify(target.config)
  const cached = catalogs.get(key)
  if (cached?.fingerprint === fingerprint) return cached.pending
  const entry: CachedCatalog = {
    fingerprint,
    pending: withClient(target, async (client) => {
      const catalog = await discover(client, target)
      const display = await Promise.all(
        catalog.uris.map(async (uri) => [uri, await resourceModes(client, catalog, uri)] as const),
      )
      catalog.displayModes = Object.fromEntries(display)
      return catalog
    }),
  }
  catalogs.set(key, entry)
  void entry.pending.then(
    (catalog) => {
      if (!catalog.incomplete) entry.app = catalog.app
      else if (catalogs.get(key) === entry) catalogs.delete(key)
    },
    () => {
      if (catalogs.get(key) === entry) catalogs.delete(key)
    },
  )
  return entry.pending
}

export async function classifyApp(target: Target) {
  await catalogFor(target)
}

function displayModes(meta: unknown): AppDisplayModes {
  const ui = record(record(meta)?.['openai/ui'])
  const available = ui?.availableDisplayModes
  return {
    availableDisplayModes: Array.isArray(available)
      ? available.filter((x): x is string => typeof x === 'string')
      : ['inline'],
    ...(typeof ui?.preferredDisplayMode === 'string' && { preferredDisplayMode: ui.preferredDisplayMode }),
  }
}

async function resourceModes(client: Client, catalog: Catalog, uri: string): Promise<AppDisplayModes> {
  const listed = catalog.resources.find((r) => r.uri === uri)
  if (listed?._meta?.['openai/ui']) return displayModes(listed._meta)
  // Some servers put display modes exclusively on resources/read contents.
  try {
    const result = await client.readResource({ uri })
    return displayModes(result.contents.find((c) => c.uri === uri && c.mimeType === mime)?._meta)
  } catch {
    catalog.incomplete = true
    return displayModes(undefined)
  }
}

export async function appInfo(target: Target, mount: string): Promise<McpAppInfo> {
  const c = await catalogFor(target)
  const mentions = record(c.extensions['openai/mentions'])
  const mentionSearchHint =
    typeof mentions?.searchHint === 'string' && mentions.searchHint.trim() ? mentions.searchHint.trim() : undefined
  return {
    entrypoints: c.entrypoints,
    hasSettings: !!c.extensions['openai/settings'],
    hasMentions: !!mentions,
    ...(mentionSearchHint && { mentionSearchHint }),
    declaresApp: c.app,
    displayModes: c.displayModes,
    id: target.runtimeName,
    pluginId: target.pluginId,
    title: target.pluginName,
    mount,
    tools: c.entries,
    resources: c.uris,
    capabilities: c.caps,
  }
}

function grant(target: Target, uri: string, nonce: string) {
  return createHmac('sha256', secret)
    .update(JSON.stringify([target.runtimeName, target.config, uri, nonce]))
    .digest('base64url')
}
export class AppRequestError extends Error {
  constructor(
    readonly status: 403 | 404,
    message: string,
  ) {
    super(message)
  }
}
export async function readApp(target: Target, uri: string) {
  return withClient(target, async (client) => {
    const catalog = await catalogFor(target)
    if (!catalog.uris.includes(uri)) throw new AppRequestError(404, 'Unknown UI resource on this server')
    const result = await client.readResource({ uri })
    const item = result.contents.find((c) => c.uri === uri && c.mimeType === mime)
    if (!item) throw Error('Expected an MCP App HTML resource')
    const listing = catalog.resources.find((r) => r.uri === uri)
    const uiMeta = record(item._meta?.ui) ?? record(listing?._meta?.ui)
    const openaiMeta = record(item._meta?.['openai/ui']) ?? record(listing?._meta?.['openai/ui'])
    const rawCsp = record(uiMeta?.csp)
    const allowLoopback =
      target.config.transport === 'stdio' && record(openaiMeta?.permissions)?.loopbackNetwork !== undefined
    const csp = rawCsp
      ? {
          ...(rawCsp.resourceDomains !== undefined && { resourceDomains: rawCsp.resourceDomains }),
          ...(rawCsp.connectDomains !== undefined && { connectDomains: rawCsp.connectDomains }),
          ...(rawCsp.frameDomains !== undefined && { frameDomains: rawCsp.frameDomains }),
          ...(allowLoopback && { allowLoopback: true }),
        }
      : undefined
    const nonce = randomBytes(16).toString('hex')
    return {
      html: 'text' in item ? item.text : Buffer.from(item.blob, 'base64').toString('utf8'),
      csp,
      modes: catalog.displayModes[uri]?.availableDisplayModes,
      metadata: item._meta ?? listing?._meta,
      grant: nonce + '.' + grant(target, uri, nonce),
    }
  })
}
export function checkAppTool(tools: readonly Pick<Tool, 'name' | '_meta'>[], name: string) {
  if (!tools.some((t) => t.name === name && toolVisible(t._meta, 'app')))
    throw new AppRequestError(403, 'Tool unavailable to this App')
}
export function callApp(
  target: Target,
  uri: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
  filePath?: string,
  chatId?: number,
): Promise<CallToolResult> {
  const nonce = token.split('.')[0]
  if (!/^[0-9a-f]{32}$/.test(nonce) || token !== nonce + '.' + grant(target, uri, nonce))
    throw new AppRequestError(403, 'App binding does not match server and resource')
  return withClient(target, async (client) => {
    const catalog = await catalogFor(target)
    if (!catalog.uris.includes(uri)) throw new AppRequestError(404, 'Unknown UI resource on this server')
    checkAppTool(catalog.allowed, name)
    console.info('[mcp-apps] tools/call', target.runtimeName, name)
    const meta = {
      ...(filePath && { 'openai/resource': { path: filePath } }),
      ...(chatId && isBuiltinCanvasTarget(target.config) && { [OPERON_CHAT_META]: chatId }),
    }
    return CallToolResultSchema.parse(
      await client.callTool({
        name,
        arguments: args,
        ...(Object.keys(meta).length ? { _meta: meta } : {}),
      }),
    )
  })
}

export type AppAction = 'search' | 'settings' | 'updateSettings'
export async function callAppAction(target: Target, action: AppAction, args: Record<string, unknown>) {
  const catalog = await catalogFor(target)
  const capability = record(catalog.extensions[action === 'search' ? 'openai/mentions' : 'openai/settings'])
  const field = { search: 'searchTool', settings: 'readTool', updateSettings: 'updateTool' }[action]
  const name = capability?.[field]
  const tool = catalog.allowed.find((t) => t.name === name)
  if (!tool || !toolVisible(tool._meta, 'app') || (action === 'search' && !tool.annotations?.readOnlyHint))
    throw new AppRequestError(403, 'App capability unavailable')
  return withClient(target, async (client) =>
    CallToolResultSchema.parse(await client.callTool({ name: tool.name, arguments: args })),
  )
}
