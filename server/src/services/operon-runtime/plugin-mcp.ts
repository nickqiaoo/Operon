import { appClassification, classifyApp } from '../mcp-apps/host.js'
import { getApiToken, API_TOKEN_HEADER, isApiTokenAuthDisabled } from '../api-token.js'
import type { McpServerEntry } from '../mcp-config.js'
import type { PluginMcpServerExport } from './codex-plugin-apps.js'
import { gatewayNeedsAuth, gatewaySignedOut, probeGatewayGrant } from './mcp-gateway.js'
import { hasMcpTokens } from './mcp-oauth.js'
import { pluginManager } from './plugins.js'

/**
 * Plugin MCP servers as other agents (Claude Code, Codex, OpenCode…) mount them.
 *
 * Computed live from the plugin manager on every session build — nothing is written to
 * `mcp-servers.json`, because the enable/disable state already lives in the plugin store and a
 * second copy would only drift. The native projection below shares App classification and gateway routing.
 */
export type PluginMcpMount =
  | (MountBase & { kind: 'direct'; entry: McpServerEntry })
  | (MountBase & { kind: 'gateway'; reason: GatewayReason })
  | (MountBase & { kind: 'skip'; reason: string })

interface MountBase {
  /** The server name other agents see. */
  name: string
  pluginId: string
  pluginName: string
  server: string
  /** Operon's internal name, `plugin-<id>:<server>` — the OAuth token-store key. */
  runtimeName: string
  transport: 'stdio' | 'http'
}

type GatewayReason = 'oauth' | 'tool-filter' | 'cwd'

/**
 * `plugin-<id>:<server>` → `plugin_<id>_<server>`, or just `plugin_<id>` when the server is named
 * after its plugin (the usual case). The colon is not legal in Claude tool names
 * (`mcp__<server>__<tool>`), and hyphens are out too: some clients treat `-` as the server↔tool
 * separator and silently drop the tools (the rule every first-party server here follows).
 *
 * Kept short on purpose: clients prefix every tool with it and model APIs cap tool names at 64
 * characters (OpenCode's `plugin_grafana_cloud_grafana_cloud_<tool>` hit 65).
 */
export function pluginMcpMountName(runtimeName: string): string {
  const match = /^plugin-(.+):([^:]+)$/.exec(runtimeName)
  const collapsed = match !== null && match[1] === match[2] ? `plugin-${match[1]}` : runtimeName
  return collapsed.replace(/[^A-Za-z0-9_]/g, '_')
}

/** Requires the plugin store to be loaded (`ensurePluginsLoaded`); before that it is empty. */
export function listPluginMcpMounts(): PluginMcpMount[] {
  return pluginManager.mcpServerExports(hasMcpTokens).map(toMount)
}

/** Resolve unclassified direct candidates before constructing a session.
 * A slow/unavailable server falls back to the filtered gateway for this mount.
 */
export async function preparePluginAppMounts(): Promise<void> {
  const candidates = pluginManager.mcpServerExports(hasMcpTokens).filter((server) => !gatewayNeedsAuth(server))
  const pending = candidates.filter((target) => appClassification(target) === undefined)
  if (!pending.length) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.allSettled(pending.map(classifyApp)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1500)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
/**
 * Plugin servers that need a sign-in: never connected, or the provider has since rejected the
 * grant. Mounted, but all they offer is `connect_required` until the user connects in Plugins.
 */
export function pluginMcpNeedingSignIn(): Array<{
  name: string
  runtimeName: string
  pluginId: string
  pluginName: string
}> {
  return pluginManager
    .mcpServerExports(hasMcpTokens)
    .filter(gatewaySignedOut)
    .map((server) => ({
      name: pluginMcpMountName(server.runtimeName),
      runtimeName: server.runtimeName,
      pluginId: server.pluginId,
      pluginName: server.pluginName,
    }))
}

/**
 * Try each OAuth plugin that has tokens on disk once, so a grant revoked on the provider's side
 * shows up in {@link pluginMcpNeedingSignIn}. One already marked rejected is tried again too: the
 * mark can come from a failure that has since passed, and nothing else would ever clear it.
 * Requires the plugin store to be loaded.
 */
export async function checkPluginSignIns(): Promise<void> {
  const servers = pluginManager
    .mcpServerExports(hasMcpTokens)
    .filter((server) => server.requiresOAuth && !gatewayNeedsAuth(server))
  await Promise.allSettled(servers.map((server) => probeGatewayGrant(server)))
}

/** The gateway-routed server a `/api/mcp-gateway/<name>` request refers to, if it still is one. */
export function findGatewayServer(name: string): PluginMcpServerExport | undefined {
  return pluginManager
    .mcpServerExports(hasMcpTokens)
    .find(
      (server) =>
        pluginMcpMountName(server.runtimeName) === name &&
        (gatewayReason(server) !== undefined || hadGatewayMount(server)),
    )
}

/** Only the native session projection uses this. The host and gateway keep the raw upstream config. */
export function nativePluginConfig(server: PluginMcpServerExport): PluginMcpServerExport['config'] {
  const classification = appClassification(server)
  if (classification === false) return server.config
  if (classification === undefined) provisionalMounts.set(server.runtimeName, JSON.stringify(server.config))
  return {
    transport: 'http',
    url: gatewayUrl(pluginMcpMountName(server.runtimeName)),
    ...(isApiTokenAuthDisabled() ? {} : { headers: { [API_TOKEN_HEADER]: getApiToken() } }),
    startupTimeoutMs: server.config.startupTimeoutMs,
    toolTimeoutMs: server.config.toolTimeoutMs,
  }
}
export function gatewayUrl(mount: string, chatId?: number | string) {
  return `http://127.0.0.1:${process.env.OPERON_PORT ?? '3100'}/api/mcp-gateway/${mount}${chatId ? '?chatId=' + encodeURIComponent(chatId) : ''}`
}

function toMount(server: PluginMcpServerExport): PluginMcpMount {
  const { config } = server
  const base: MountBase = {
    name: pluginMcpMountName(server.runtimeName),
    pluginId: server.pluginId,
    pluginName: server.pluginName,
    server: server.server,
    runtimeName: server.runtimeName,
    transport: config.transport,
  }
  const reason = gatewayReason(server)
  if (reason !== undefined) {
    if (appClassification(server) === undefined)
      provisionalMounts.set(server.runtimeName, JSON.stringify(server.config))
    return { ...base, kind: 'gateway', reason }
  }

  if (config.transport === 'stdio') {
    if (config.command === undefined) return { ...base, kind: 'skip', reason: 'stdio server has no command' }
    return {
      ...base,
      kind: 'direct',
      entry: {
        command: config.command,
        ...(config.args !== undefined ? { args: [...config.args] } : {}),
        ...(config.env !== undefined ? { env: { ...config.env } } : {}),
      },
    }
  }

  if (config.url === undefined) return { ...base, kind: 'skip', reason: 'http server has no url' }
  const headers: Record<string, string> = { ...(config.headers ?? {}) }
  // Resolved here, in Operon's environment: the agent CLI may not inherit the same variables.
  const bearer = config.bearerTokenEnvVar !== undefined ? process.env[config.bearerTokenEnvVar] : undefined
  if (bearer) headers['Authorization'] = `Bearer ${bearer}`
  return {
    ...base,
    kind: 'direct',
    entry: { type: 'http', url: config.url, ...(Object.keys(headers).length > 0 ? { headers } : {}) },
  }
}

/**
 * Why a server has to go through Operon's gateway instead of being handed out as-is:
 * - `oauth`: the token must stay inside Operon (one login shared by every agent);
 * - `tool-filter`: agent CLIs have no portable way to express allowed/blocked tools;
 * - `cwd`: agent CLI MCP configs have no portable working directory.
 */
// A CLI may retain its mount for the whole session. An unknown server initially
// mounted behind the gateway must keep that URL usable after discovery.
const provisionalMounts = new Map<string, string>()
export function hadGatewayMount(server: PluginMcpServerExport): boolean {
  return provisionalMounts.get(server.runtimeName) === JSON.stringify(server.config)
}
function gatewayReason(server: PluginMcpServerExport): GatewayReason | undefined {
  if (server.requiresOAuth) return 'oauth'
  if (server.config.allowedTools !== undefined || server.config.blockedTools !== undefined) return 'tool-filter'
  if (server.config.transport === 'stdio' && server.config.cwd !== undefined) return 'cwd'
  const classification = appClassification(server)
  if (classification !== false) return 'tool-filter'
  return undefined
}