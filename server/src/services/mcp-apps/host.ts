import manifest from '../../../../package.json' with { type: 'json' }
import { createHmac, randomBytes } from 'node:crypto'
import { qualifyMcpToolName, mcpOAuthSettings } from 'operon-agents/mcp'
import {
  McpAppsError,
  McpAppsHost,
  mcpToolAllowed,
  mcpToolVisible,
  type McpAppCallOptions,
  type McpAppServer,
} from 'operon-agents/mcp-apps'
import { OPERON_SESSION_META, record, type McpAppInfo } from '../../../../shared/mcp-apps.js'
import { diagnoseRunAsNode } from '../operon-runtime/plugin-launch.js'
import { startOnce } from '../operon-runtime/mcp-protocol.js'
import { isBuiltinCanvasTarget } from '../operon-runtime/builtin-canvas.js'
import { isBuiltinOpenArtifactsTarget } from '../operon-runtime/builtin-open-artifacts.js'
import type { PluginMcpServerExport } from '../operon-runtime/codex-plugin-apps.js'
import { hasMcpTokens, mcpOAuthService, onMcpAuthChanged } from '../operon-runtime/mcp-oauth.js'
import { collectForm } from './forms.js'

/**
 * Operon's MCP Apps host: the framework's `McpAppsHost` (connections, catalog, chat-scoped
 * sharing, forms) applied to plugin servers, plus what is Operon's own — plugin sign-in, the
 * browser-facing grant that binds an App frame to its server and resource, and which declared
 * permissions Operon honours.
 */
type Tool = Awaited<ReturnType<McpAppsHost['tools']>>[number]
type CallToolResult = Awaited<ReturnType<McpAppsHost['callTool']>>
type Target = PluginMcpServerExport & { onToolError?: (name: string, error: unknown) => void }

const host = new McpAppsHost({
  clientInfo: { name: 'Operon', version: manifest.version },
  elicit: (chat, params) => collectForm(Number(chat), params),
  oauthProvider: ({ key, config }) => {
    // Only a server signed in through Operon's Plugins page; a configured token or headers win.
    if (config.url === undefined || config.bearerTokenEnvVar !== undefined || config.headers !== undefined)
      return undefined
    if (!hasMcpTokens(key, config.url)) return undefined
    return mcpOAuthService.getProvider(key, config.url, mcpOAuthSettings(config))
  },
  onConnectError: async ({ key, config }) => {
    if (config.transport === 'stdio') await diagnoseRunAsNode(config, key)
  },
})
onMcpAuthChanged((key) => host.invalidate(key))

const server = (target: Target): McpAppServer => ({ key: target.runtimeName, config: startOnce(target.config) })

export function toolAllowed(target: Target, name: string) {
  return mcpToolAllowed(target.config, name)
}

export function catalogTools(target: Target): Promise<Tool[]> {
  return host.tools(server(target))
}

async function callTool(
  target: Target,
  name: string,
  args: Record<string, unknown> | null,
  options: McpAppCallOptions,
) {
  try {
    return await host.callTool(server(target), name, args, options)
  } catch (error) {
    target.onToolError?.(name, error)
    throw error
  }
}

/** A model's call through the gateway. An App server sees the calling chat in `_meta`. */
export function callCatalogTool(
  target: Target,
  name: string,
  args: Record<string, unknown> | null,
  signal?: AbortSignal,
  chatId?: number,
): Promise<CallToolResult> {
  return callTool(target, name, args, {
    ...(chatId ? { session: chatId } : {}),
    ...(signal && { signal }),
    // Built-in servers read their chat even before they are classified as an App.
    ...(chatId &&
      (isBuiltinCanvasTarget(target.config) || isBuiltinOpenArtifactsTarget(target.config)) && {
        meta: { [OPERON_SESSION_META]: chatId },
      }),
  })
}

export function appClassification(target: Target) {
  return host.isApp(server(target))
}

export function resetAppConnections() {
  host.reset()
}

export function invalidateServerCatalog(key: string) {
  host.invalidate(key)
}

export async function classifyApp(target: Target) {
  await host.catalog(server(target))
}

export async function appInfo(target: Target, mount: string): Promise<McpAppInfo> {
  const c = await host.catalog(server(target))
  const mentions = record(c.extensions['openai/mentions'])
  const mentionSearchHint =
    typeof mentions?.searchHint === 'string' && mentions.searchHint.trim() ? mentions.searchHint.trim() : undefined
  return {
    entrypoints: c.entrypoints,
    hasSettings: !!c.extensions['openai/settings'],
    hasMentions: !!mentions,
    ...(mentionSearchHint && { mentionSearchHint }),
    declaresApp: c.isApp,
    displayModes: c.displayModes,
    id: target.runtimeName,
    pluginId: target.pluginId,
    title: target.pluginName,
    mount,
    tools: c.appTools.map((t) => ({ ...t, qualifiedName: qualifyMcpToolName(target.runtimeName, t.name) })),
    resources: c.uris,
    capabilities: c.capabilities,
  }
}

const secret = randomBytes(32)
function grant(target: Target, uri: string, nonce: string) {
  return createHmac('sha256', secret)
    .update(JSON.stringify([target.runtimeName, target.config, uri, nonce]))
    .digest('base64url')
}
export class AppRequestError extends Error {
  constructor(
    readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message)
  }
}
function requestError(error: unknown): never {
  if (error instanceof McpAppsError) throw new AppRequestError(error.code === 'not_found' ? 404 : 403, error.message)
  throw error
}

export async function readApp(target: Target, uri: string) {
  const resource = await host.readResource(server(target), uri).catch(requestError)
  // Loopback only for a local process or the built-in Open Artifacts server, and only when the App asks for it.
  const allowLoopback =
    (target.config.transport === 'stdio' || isBuiltinOpenArtifactsTarget(target.config)) &&
    resource.permissions?.loopbackNetwork !== undefined
  const csp = resource.csp && { ...resource.csp, ...(allowLoopback && { allowLoopback: true }) }
  const nonce = randomBytes(16).toString('hex')
  return {
    html: resource.html,
    csp,
    modes: resource.displayModes.availableDisplayModes,
    metadata: resource.metadata,
    grant: nonce + '.' + grant(target, uri, nonce),
  }
}

export function checkAppTool(tools: readonly Pick<Tool, 'name' | '_meta'>[], name: string) {
  if (!tools.some((t) => t.name === name && mcpToolVisible(t._meta, 'app')))
    throw new AppRequestError(403, 'Tool unavailable to this App')
}

/** A call from an App frame, bound by its grant to the server and resource it was served. */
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
  return (async () => {
    const catalog = await host.catalog(server(target))
    if (!catalog.uris.includes(uri)) throw new AppRequestError(404, 'Unknown UI resource on this server')
    checkAppTool(catalog.tools, name)
    console.info('[mcp-apps] tools/call', target.runtimeName, name)
    return callTool(target, name, args, {
      audience: 'app',
      ...(chatId ? { session: chatId } : {}),
      ...(filePath && { meta: { 'openai/resource': { path: filePath } } }),
    })
  })()
}

export type AppAction = 'search' | 'settings' | 'updateSettings'
export async function callAppAction(target: Target, action: AppAction, args: Record<string, unknown>) {
  const catalog = await host.catalog(server(target))
  const capability = record(catalog.extensions[action === 'search' ? 'openai/mentions' : 'openai/settings'])
  const field = { search: 'searchTool', settings: 'readTool', updateSettings: 'updateTool' }[action]
  const name = capability?.[field]
  const tool = catalog.tools.find((t) => t.name === name)
  if (!tool || !mcpToolVisible(tool._meta, 'app') || (action === 'search' && !tool.annotations?.readOnlyHint))
    throw new AppRequestError(403, 'App capability unavailable')
  return host.callTool(server(target), tool.name, args, { audience: 'app' })
}
