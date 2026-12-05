import {
  catalogTools,
  callCatalogTool,
  probeCatalogGrant,
  invalidateServerCatalog,
  toolAllowed,
} from '../mcp-apps/host.js'
import { toolVisible } from '../../../../shared/mcp-apps.js'
import type { MCPTool, MCPToolResult } from 'operon-agents/mcp'
import { createRuntimeLogger } from '@operon/agent-runtime'
import type { PluginMcpServerExport } from './codex-plugin-apps.js'
import { hasMcpTokens, notifyMcpAuthChanged, onMcpAuthChanged } from './mcp-oauth.js'

/**
 * Model-facing side of the plugin MCP gateway (`/api/mcp-gateway/<name>`).
 *
 * Listing, invocation and explicit grant checks share the host's authenticated MCP client.
 */
const logger = createRuntimeLogger('mcp-gateway')

/** Thrown when the server needs a login that hasn't happened (or no longer works). */
export class GatewayNeedsAuthError extends Error {
  constructor(server: PluginMcpServerExport) {
    super(
      `${server.server} (${server.pluginName} plugin) is not connected. Sign in to it in Operon → Plugins (sidebar). ` +
      'Its tools usually appear in this conversation right after; otherwise start a new conversation.',
    )
    this.name = 'GatewayNeedsAuthError'
  }
}

/**
 * Servers whose stored grant the provider turned down (a 401 that survived the token refresh).
 * The tokens can still be on disk, so `gatewayNeedsAuth` can't tell; this is what says "signed
 * out" until the user connects again (any sign-in change clears it).
 */
const rejectedGrants = new Set<string>()
onMcpAuthChanged((runtimeName) => rejectedGrants.delete(runtimeName))

/** Signed out as far as this process knows: never signed in, or the provider rejected the grant. */
export function gatewaySignedOut(server: PluginMcpServerExport): boolean {
  return gatewayNeedsAuth(server) || rejectedGrants.has(server.runtimeName)
}

/**
 * Connect once (or reuse the pooled connection) to find out whether a signed-in server's grant
 * still works; a rejected one lands in `rejectedGrants`. Never throws, and gives up after
 * `timeoutMs` — a slow provider says nothing either way.
 */
export async function probeGatewayGrant(server: PluginMcpServerExport, timeoutMs = 10_000): Promise<void> {
  if (gatewayNeedsAuth(server)) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    withGatewayAuth(server, () => probeCatalogGrant(server)).catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    }),
  ])
  clearTimeout(timer)
}

export function gatewayNeedsAuth(server: PluginMcpServerExport): boolean {
  // Checked before connecting on purpose: an unauthorized connect would make the OAuth provider
  // start its own browser flow, which from a background agent session is just noise.
  return server.requiresOAuth && (server.config.url === undefined || !hasMcpTokens(server.runtimeName, server.config.url))
}

export async function gatewayListTools(server: PluginMcpServerExport): Promise<MCPTool[]> {
  const tools = await withGatewayAuth(server, () => catalogTools(server))
  return tools.filter((tool) => toolAllowed(server, tool.name) && toolVisible(tool._meta, 'model'))
}

export async function gatewayCallTool(
  server: PluginMcpServerExport,
  name: string,
  args: Record<string, unknown> | null,
  signal?: AbortSignal,
  chatId?: number,
): Promise<MCPToolResult> {
  return withGatewayAuth(
    server,
    async () => (await callCatalogTool(server, name, args, signal, chatId)) as MCPToolResult,
  )
}

async function withGatewayAuth<T>(server: PluginMcpServerExport, fn: () => Promise<T>): Promise<T> {
  if (gatewayNeedsAuth(server)) throw new GatewayNeedsAuthError(server)
  try {
    const result = await fn()
    rejectedGrants.delete(server.runtimeName)
    return result
  } catch (error) {
    if (!isUnauthorizedLike(error)) throw error
    // The OAuth provider already tried a refresh inside the transport; a 401 surviving that means
    // the grant is gone. Drop the connection so the next attempt after re-login starts clean.
    invalidateServerCatalog(server.runtimeName)
    markRejected(server, error)
    throw new GatewayNeedsAuthError(server)
  }
}

function markRejected(server: PluginMcpServerExport, error: unknown): void {
  // The SDK swallows a failed token refresh (network, 5xx, malformed response) and reports it as a
  // plain 401, so this line is the only trace of why a signed-in server reads as signed out.
  const tokensKept = server.config.url !== undefined && hasMcpTokens(server.runtimeName, server.config.url)
  logger.warn(
    `${server.runtimeName}: provider rejected the grant (${tokensKept ? 'tokens still on disk' : 'tokens cleared'}): ` +
      (error instanceof Error ? `${error.name}: ${error.message}` : String(error)),
  )
  signalIfGrantCleared(server)
  // After the signal: it fires the auth-changed listeners, which clear this mark.
  rejectedGrants.add(server.runtimeName)
}

/**
 * A dead grant makes the MCP SDK delete the stored tokens. Tell connected agents, so they swap the
 * real tools for `connect_required`. Only when the tokens are actually gone: if they are still
 * there, re-listing would hit the same 401 and notify again, forever.
 */
function signalIfGrantCleared(server: PluginMcpServerExport): void {
  if (server.config.url !== undefined && !hasMcpTokens(server.runtimeName, server.config.url)) {
    notifyMcpAuthChanged(server.runtimeName)
  }
}

// Same heuristic the framework's MCP manager uses to decide a server is in needs-auth.
function isUnauthorizedLike(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'UnauthorizedError') return true
  const code = (error as { code?: unknown }).code
  if (code === 401 || code === '401') return true
  return /\b401\b/.test(error.message) || /unauthorized/i.test(error.message)
}
