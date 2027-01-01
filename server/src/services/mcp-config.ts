import { getOperonHome } from '../../../shared/operon-home.js'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getEmbeddingConfig } from './vector/embeddings.js'
import { VECTOR_MEMORY_IN_CHATS } from './memory/in-chats.js'
import { MemoryService } from './memory/index.js'
import { getBrowserUseConfig } from './browser-use-config.js'
import { getComputerUseConfig } from './computer-use-config.js'
import { getChromeUseConfig } from './chrome-use-config.js'
import type { AgentMcpContext } from './ai/types.js'
import { getApiToken, isApiTokenAuthDisabled } from './api-token.js'
import { gatewayUrl, listPluginMcpMounts } from './operon-runtime/plugin-mcp.js'

const DATA_DIR = process.env.OPERON_DATA_DIR || path.join(getOperonHome(), 'data')
const MCP_CONFIG_PATH = path.join(DATA_DIR, 'mcp-servers.json')

export type McpStdioConfig = {
  type?: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
}

export type McpHttpConfig = {
  type: 'http'
  url: string
  headers?: Record<string, string>
  /** See `RuntimeMcpServer` in agent-runtime. */
  alwaysLoadTools?: readonly string[]
}

export type McpSseConfig = {
  type: 'sse'
  url: string
  headers?: Record<string, string>
}

export type McpServerEntry = McpStdioConfig | McpHttpConfig | McpSseConfig

export type McpServersConfig = Record<string, McpServerEntry>

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
}

export function getMcpServers(): McpServersConfig {
  try {
    ensureDataDir()
    if (!fs.existsSync(MCP_CONFIG_PATH)) return {}
    const raw = fs.readFileSync(MCP_CONFIG_PATH, 'utf-8')
    return JSON.parse(raw) as McpServersConfig
  } catch {
    return {}
  }
}

export function saveMcpServers(servers: McpServersConfig): void {
  ensureDataDir()
  // User-configured servers may carry auth headers — owner-only. The mode only
  // applies on create, so also tighten a pre-existing file.
  fs.writeFileSync(MCP_CONFIG_PATH, JSON.stringify(servers, null, 2), { encoding: 'utf-8', mode: 0o600 })
  fs.chmodSync(MCP_CONFIG_PATH, 0o600)
}

// The MCP-mount context is defined once as AgentMcpContext (ai/types) and shared:
// the chat request carries it and forwards it here verbatim.
export type BuildMcpOptions = AgentMcpContext & {
  /** Mount the vector memory server although chats don't get it: the memory extractor works through it. */
  vectorMemory?: boolean
}

/**
 * The tools of `operon_cua_repl`. Their description is where the model learns how
 * a first call has to look, so they are never left for it to search for, nor
 * wrapped in an agent's own code mode (a program that writes programs).
 */
export const CUA_REPL_TOOLS = ['js', 'js_reset'] as const

/** The tools of `project_threads` (routes/project-threads-mcp.ts). */
export const PROJECT_THREAD_TOOLS = [
  'project_task_list',
  'project_task_get',
  'project_thread_list',
  'project_thread_send',
] as const

/**
 * The MCP servers that are wholly Operon's own plumbing — agents talking to the
 * channel, the board, memory and each other. Their calls carry the host's own
 * policy, so providers are told not to put them through an approval step
 * (Claude Code and Qoder: operonMcpApprovals, Codex:
 * `approvedMcpServers`). An unattended channel or thread session would otherwise
 * stall on a prompt nobody in the channel can see.
 */
export const OPERON_OWN_MCP_SERVERS = [
  'memory',
  'workspace_chat',
  'taskboard',
  'im_chat',
  'team_inbox',
  'project_threads',
] as const

// First-party loopback MCP servers must present the startup token like every
// other /api caller. It rides the URL query, NOT a `headers` field, for the
// same reason agent identity does (see below): some MCP clients silently drop
// server entries whose config carries fields they don't recognize.
export function withApiToken(url: string): string {
  if (isApiTokenAuthDisabled()) return url
  return `${url}${url.includes('?') ? '&' : '?'}token=${getApiToken()}`
}

function formatMcpServerTarget(entry: McpServerEntry): string {
  if ('command' in entry) {
    const args = entry.args?.length ? ` ${entry.args.join(' ')}` : ''
    return `stdio:${entry.command}${args}`
  }

  // The token is a credential; keep it out of the startup log.
  return `${entry.type}:${entry.url.replace(/([?&]token=)[^&]+/, '$1***')}`
}

/**
 * The user's own servers, as an agent run through `providerId` (CLI name) gets them: Settings → MCP
 * plus the installed plugins'. These are the services an agent can look at and work with;
 * first-party servers (memory, task board, …) go on top. Shared by chats and the assistant's
 * workers, so both see the same services under the same names.
 */
export function userMcpServersForCli(providerId: string, chatId?: number | string): McpServersConfig {
  const servers = getMcpServers()

  // Drop legacy first-party names even if they exist in the persisted config.
  // The old bridge names point at removed routes; task_board was superseded by
  // taskboard and would otherwise register the same endpoint twice.
  delete servers['chat_bridge']
  delete servers['im_bridge']
  delete servers['inbox']
  delete servers['team_inbox']
  delete servers['task_board']

  // Remove only legacy Operon mounts. A user's external Node REPL keeps its
  // own name and configuration (in particular Codex's stdio node_repl).
  for (const name of ['node_repl', 'operon_node_repl', 'operonrepl']) {
    const entry = servers[name]
    if (!entry || !('url' in entry)) continue
    try {
      const url = new URL(entry.url)
      if (
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        ['/api/node-repl-mcp', '/api/operonrepl-mcp', '/api/operon-cua-repl-mcp'].includes(url.pathname)
      ) {
        delete servers[name]
      }
    } catch {
      // Leave invalid user configuration to the client's normal validation.
    }
  }

  // Plugin MCP servers reach every agent, not just Operon. Operon (`operon`) is skipped: its
  // harness already reads them from the plugin manager, with its own OAuth. Servers that need a
  // login (or a tool filter / cwd no CLI config can express) are routed through Operon's gateway,
  // so the token never leaves this process.
  if (providerId !== 'operon') {
    for (const mount of listPluginMcpMounts()) {
      if (servers[mount.name] !== undefined) {
        console.warn(
          `[MCP] plugin server ${mount.runtimeName} skipped: "${mount.name}" is already configured in Settings → MCP`,
        )
        continue
      }
      if (mount.kind === 'skip') {
        console.warn(`[MCP] plugin server ${mount.runtimeName} skipped: ${mount.reason}`)
        continue
      }
      // A gateway URL never encodes sign-in state: changing it would change the session-reuse
      // fingerprint and rebuild the whole agent session on login. The gateway pushes
      // `tools/list_changed` instead (see routes/mcp-gateway.ts).
      servers[mount.name] =
        mount.kind === 'direct' ? mount.entry : { type: 'http', url: withApiToken(gatewayUrl(mount.name, chatId)) }
    }
  }
  return servers
}

/** "&project=<root path>" for a chat that works in a project. */
function memoryProjectParam(chatId: number | undefined): string {
  if (chatId === undefined) return ''
  try {
    const project = MemoryService.getInstance().getEngine().projectOfChat(chatId)
    return project === null ? '' : `&project=${encodeURIComponent(project)}`
  } catch {
    // Memory is not open, so there is nothing to tell the chat either.
    return ''
  }
}

/**
 * Build full MCP servers config for a CLI adapter.
 * Merges user-configured servers + external_agent and the other first-party servers.
 * Pass agentId (+ channelId for messaging, projectId for taskboard, or imBridge: true for
 * IM) to also inject first-party agent communication MCP servers.
 */
export function buildMcpServersForCli(
  providerId: string,
  options?: BuildMcpOptions,
  callerProviderId?: string,
): McpServersConfig {
  return buildMcpMountsForCli(providerId, options, callerProviderId).servers
}

function buildMcpMountsForCli(
  providerId: string,
  options?: BuildMcpOptions,
  /** Runtime provider id of the caller (`custom`, `claude-code`, …), as opposed to
   *  the CLI name `providerId` carries. Included in the external agent registration URL. */
  callerProviderId?: string,
) {
  const userServers = userMcpServersForCli(providerId, providerId === 'opencode' ? undefined : options?.chatId)
  const servers: McpServersConfig = {}
  const appPort = process.env.OPERON_PORT ?? '3100'
  // OpenCode keeps one MCP client per server name for a whole directory, so a chat id
  // in the URL would be the first tab's for every tab. Its URLs name no conversation;
  // a plugin tags each call with the calling session instead (agent-runtime
  // caller-identity.ts, resolved in mcp-caller.ts).
  const urlChatId = providerId === 'opencode' ? '' : (options?.chatId ?? '')

  // The chat id is only noted beside what the chat writes. The project says which
  // preferences the chat is told (memory/prompts.ts) and which project it writes for.
  if ((VECTOR_MEMORY_IN_CHATS || options?.vectorMemory) && getEmbeddingConfig()?.enabled) {
    servers['memory'] = {
      type: 'http',
      url: withApiToken(
        `http://127.0.0.1:${appPort}/api/memory-mcp?chatId=${urlChatId}${memoryProjectParam(options?.chatId)}`,
      ),
    }
  }

  // operon_cua_repl backs Computer Use and Browser Use: the model runs JS inside it to
  // drive the browser and the desktop.
  //
  // The sessionId is baked into the URL. The kernel keeps `globalThis` alive
  // across turns, which is how `agent.browsers` gets reused, so two conversations
  // sharing one JavaScript world would see each other's variables. The route
  // therefore gives each sessionId its own vm context (inside a kernel process
  // shared by all of them).
  // This is also why identity does not come from per-request metadata: a
  // statically configured kernel is spawned identically for every session and can
  // only be told who it is on each request. Operon computes mcpServers per session
  // in the host, so identity can be baked in at mount time. A client that does
  // send `_meta` still wins; for the rest the route synthesises it from the URL.
  //
  // Gated by the three master switches in Settings, the same shape as memory
  // being gated on embedding config above.
  //
  // Note this is an OR, not one MCP per feature. operon_cua_repl is a single server
  // exposing `js` and `js_reset`, and Computer Use (`cua.getApp`), Browser Use and
  // Chrome (both `agent.browsers`, differing only in backend) all live inside the
  // same kernel. There is no such thing as "the Computer Use MCP": if any one of
  // them is on, operon_cua_repl has to be mounted, or that feature's skill will tell the
  // model to call a tool that was never mounted.
  // What differs between them lives elsewhere: Browser relies on its skill plus an
  // approval policy, Chrome adds a native host (see chrome-use.ts), and Computer
  // depends on whether the Swift service starts (see node-repl-mcp.ts).
  //
  // This computes mcpServers for *new* sessions. Sessions already running had
  // theirs computed at creation, and turning a switch off does not reach back to
  // them, which is why the node-repl-mcp route checks again to catch those.
  const operonReplEnabled =
    getBrowserUseConfig().enabled || getComputerUseConfig().enabled || getChromeUseConfig().enabled
  // Use the same distinct name on every provider, including Codex, whose own
  // stdio `node_repl` must never be merged with our HTTP configuration.
  //
  // Without the OpenCode rule above, every tab would get the first tab's kernel.
  if (options?.chatId != null && operonReplEnabled) {
    servers['operon_cua_repl'] = {
      type: 'http',
      url: withApiToken(
        providerId === 'opencode'
          ? `http://127.0.0.1:${appPort}/api/operon-cua-repl-mcp`
          : `http://127.0.0.1:${appPort}/api/operon-cua-repl-mcp?sessionId=${options.chatId}`,
      ),
      alwaysLoadTools: CUA_REPL_TOOLS,
    }
  }

  // A delegation opens an independent child chat, including when both chats use Operon.
  // Caller and stable chat identity ride the URL; the route derives the list live (same reasoning
  // as `workflow` below). Baking the list in made the URL depend on
  // `isAdapterAvailable`, a live probe — one CLI appearing or timing out rewrote the
  // URL, which changed the session-reuse fingerprint and silently rebuilt the
  // session, reconnecting every MCP server with it.
  servers['external_agent'] = {
    type: 'http',
    url: withApiToken(
      `http://127.0.0.1:${appPort}/api/external-agent-mcp` +
        `?caller=${encodeURIComponent(callerProviderId ?? '')}&chatId=${urlChatId}`,
    ),
  }

  // project_threads = a Project's Board cards and its other threads, for a thread of
  // that Project. A server of its own so its tools stay loaded (a thread that never
  // looks would not know it has anyone to ask), and because OpenCode would list them
  // to every chat in the directory under a shared name. Same OpenCode rule as above.
  if (options?.projectThread) {
    servers['project_threads'] = {
      type: 'http',
      url: withApiToken(`http://127.0.0.1:${appPort}/api/project-threads-mcp?chatId=${urlChatId}`),
      alwaysLoadTools: PROJECT_THREAD_TOOLS,
    }
  }

  // workflow = deterministic multi-agent orchestration (OperonWorkflow tool). Always
  // injected. cwd rides the URL so sub-agent sessions spawn in this session's
  // workspace; the agent list deliberately does NOT — it is the same for every
  // caller, and baking it in here froze it at session-creation time. The route
  // reads it live instead (see workflow-mcp.ts).
  servers['workflow'] = {
    type: 'http',
    url: withApiToken(
      `http://127.0.0.1:${appPort}/api/workflow-mcp?sessionId=${urlChatId}` +
        `&cwd=${encodeURIComponent(options?.cwd ?? '')}`,
    ),
  }

  // schedule = the Schedule page's recurring tasks, so a conversation can set one up.
  // The chat id is only the caller: it supplies the defaults (agent, model, workspace)
  // and keeps a scheduled run from creating more scheduled runs. Same OpenCode rule
  // as external_agent.
  servers['schedule'] = {
    type: 'http',
    url: withApiToken(`http://127.0.0.1:${appPort}/api/schedule-mcp?chatId=${urlChatId}`),
  }

  // visual = html_render, a page shown inline where the call appears. It needs no
  // caller: the page is stored as an attachment and the tool result points at it.
  // cwd bounds where the page's local images may be read from (workspace + temp).
  // Same for every OpenCode tab, which share one directory, so it is safe there too.
  servers['visual'] = {
    type: 'http',
    url: withApiToken(`http://127.0.0.1:${appPort}/api/visual-mcp?cwd=${encodeURIComponent(options?.cwd ?? '')}`),
  }

  // Server names use underscores (not hyphens): some MCP clients / tool-name
  // regexes treat `-` as the server↔tool separator and silently drop tools
  // whose namespace contains it. Keep names in [a-zA-Z0-9_].
  //
  // Agent identity goes in the URL query string (not HTTP headers): some
  // MCP clients (notably the Python SDK used by kimi) silently drop server
  // entries that include a `headers` field they don't recognize.
  if (options?.agentId && (options.channelId || options.projectId) && !options.sourceChatId) {
    servers['workspace_chat'] = {
      type: 'http',
      url: withApiToken(
        `http://127.0.0.1:${appPort}/api/workspace-chat-mcp?sessionChatId=${options.chatId ?? ''}&agentId=${options.agentId}` +
          (options.projectId ? `&projectId=${options.projectId}` : '') +
          // The session's own channel: each channel has its own session, so
          // check_messages must not read (and mark read) another channel's.
          (options.channelId ? `&channelId=${options.channelId}` : '') +
          // A thread session reads only its thread.
          (options.threadRootId ? `&threadRootId=${options.threadRootId}` : ''),
      ),
    }
  }
  if (options?.agentId && options.projectId) {
    servers['taskboard'] = {
      type: 'http',
      url: withApiToken(
        `http://127.0.0.1:${appPort}/api/task-board-mcp?sessionChatId=${options.chatId ?? ''}&agentId=${options.agentId}&projectId=${options.projectId}` +
          // Where the board's calls come from — derived server-side, never model-supplied. A channel
          // agent carries channelId; a direct user chat carries sourceChatId (mutually
          // exclusive).
          (options.channelId ? `&channelId=${options.channelId}` : '') +
          (options.sourceChatId ? `&sourceChatId=${options.sourceChatId}` : ''),
      ),
    }
    console.log(
      `[MCP] ${options.sourceChatId ? 'taskboard' : 'workspace_chat/taskboard'} injected for agent ${options.agentId} project ${options.projectId}`,
    )
  }

  const merged = { ...userServers, ...servers }
  const serverEntries = Object.entries(merged)
  if (serverEntries.length > 0) {
    console.log(`[MCP] buildMcpServersForCli(${providerId}) OPERON_PORT=${appPort}`)
    for (const [name, entry] of serverEntries) {
      console.log(`[MCP] ${providerId}.${name} => ${formatMcpServerTarget(entry)}`)
    }
  }
  return { servers: merged, builtins: servers }
}

/**
 * Runtime provider id → the adapter name buildMcpServersForCli expects. Every
 * real provider whose runtime accepts MCP receives the same first-party servers.
 * Fake intentionally stays out: its deterministic scripts do not run MCP tools.
 */
const MCP_CLI_NAME_BY_PROVIDER: Record<string, string> = {
  'claude-code': 'claude-code',
  codex: 'codex',
  kimi: 'kimi',
  opencode: 'opencode',
  cursor: 'cursor',
  grok: 'grok',
  qoder: 'qoder',
  copilot: 'copilot',
  antigravity: 'antigravity',
  custom: 'operon',
}

/**
 * For the end-to-end test server only: its fake agent gets MCP servers too, so as
 * a Bot it speaks through bot_message like a real one. Unit tests leave it
 * without any, as nothing listens there and the URLs would reach an installed Operon.
 */
export function mountMcpForFakeAgent(): void {
  MCP_CLI_NAME_BY_PROVIDER.fake = 'fake'
}

/** The tools of `code_review` (routes/code-review-mcp.ts). All of them only read. */
export const CODE_REVIEW_TOOLS = [
  'pull_request',
  'changed_files',
  'read_diff',
  'read_file',
  'find_files',
  'search_code',
  'line_comments',
] as const

/**
 * What the conversation beside a pull request gets, and all it gets: it reads
 * what strangers wrote, so none of the user's own servers are within reach of
 * that text. Each such conversation has a directory of its own, but OpenCode
 * still names no conversation in the URL (see external_agent above).
 */
export function resolveReviewMcp(providerId: string, chatId: number) {
  if (!mcpCliName(providerId)) return undefined
  const servers: McpServersConfig = {
    code_review: {
      type: 'http',
      url: withApiToken(
        `http://127.0.0.1:${process.env.OPERON_PORT ?? '3100'}/api/code-review-mcp?chatId=${providerId === 'opencode' ? '' : chatId}`,
      ),
      alwaysLoadTools: CODE_REVIEW_TOOLS,
    },
  }
  return { servers, builtins: servers }
}

/** The CLI name {@link buildMcpServersForCli} expects for a runtime provider id; undefined = no MCP. */
export function mcpCliName(runtimeProviderId: string): string | undefined {
  return MCP_CLI_NAME_BY_PROVIDER[runtimeProviderId]
}

/**
 * Host-side entry point: resolve the MCP servers a session should expose, keyed
 * by runtime provider id. Returns undefined for providers that opt out of MCP
 * injection, preserving their previous no-MCP behavior.
 */
export function resolveMcpServersForSession(
  providerId: string,
  options?: BuildMcpOptions,
): McpServersConfig | undefined {
  return resolveSessionMcp(providerId, options)?.servers
}

/** Keep host mounts separate so a plugin with a familiar name cannot inherit approvals. */
export function resolveSessionMcp(providerId: string, options?: BuildMcpOptions) {
  const cliName = mcpCliName(providerId)
  return cliName ? buildMcpMountsForCli(cliName, options, providerId) : undefined
}
