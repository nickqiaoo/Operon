import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import type { Model } from '../../types.js'
import type { AcpDiscoveryContext, AcpModelDiscovery, AcpProviderConfig } from '../acp/index.js'

/**
 * Google Antigravity over ACP: the `agy` CLI's own `acp` subcommand, sharing the
 * CLI's sign-in, settings and permission rules.
 *
 * Shown until the first successful probe; the real list and default come from
 * `session/new`'s `configOptions`, where reasoning effort is an option of its
 * own rather than part of the model id.
 */
export const ANTIGRAVITY_DEFAULT_MODEL_ID = 'gemini-4-neon'

const ANTIGRAVITY_FALLBACK_MODELS: Model[] = [
  {
    id: ANTIGRAVITY_DEFAULT_MODEL_ID,
    name: 'Gemini 4 Neon',
    description: "Google's Antigravity coding agent",
    providerId: 'antigravity',
    providerLabel: 'Antigravity',
    providerLogo: 'antigravity',
  },
]

/**
 * Antigravity advertises its models on the `session/new` response, not on
 * `initialize` — hence `modelProbe: 'session'`. This reads the older `models`
 * field (flat ids that encode the effort, `gemini-4-neon-high`); the descriptor
 * prefers `configOptions` when the agent sends them, which `agy acp` does.
 */
function extractAntigravityModels(ctx: AcpDiscoveryContext, preferredModelId?: string): AcpModelDiscovery {
  const available = ctx.session?.models?.availableModels ?? []
  const models: Model[] = available.map((entry) => ({
    id: entry.modelId,
    name: entry.name || entry.modelId,
    providerId: 'antigravity',
    providerLabel: 'Antigravity',
    providerLogo: 'antigravity',
  }))

  const resolved = models.length > 0 ? models : ANTIGRAVITY_FALLBACK_MODELS
  const availableIds = new Set(resolved.map((m) => m.id))
  const advertisedCurrent = ctx.session?.models?.currentModelId

  const currentModelId =
    preferredModelId && availableIds.has(preferredModelId)
      ? preferredModelId
      : advertisedCurrent && availableIds.has(advertisedCurrent)
        ? advertisedCurrent
        : (resolved.find((m) => m.id === ANTIGRAVITY_DEFAULT_MODEL_ID)?.id ?? resolved[0].id)
  // A stale preference (a model id that no longer exists) must not survive as the
  // label: it would name a model the agent cannot select.

  return { models: resolved, currentModelId, ...(models.length ? {} : { fallback: true }) }
}

/** Share concurrent reads only. A network change can enable or replace the proxy. */
let cachedSystemProxy: Promise<string | null> | undefined
const execFileAsync = promisify(execFile)

/** The macOS system HTTPS proxy out of `scutil --proxy`, as a URL — or null when there isn't one. */
export function parseSystemHttpsProxy(scutilOutput: string): string | null {
  if (!/^\s*HTTPSEnable\s*:\s*1\s*$/m.test(scutilOutput)) return null
  const host = scutilOutput.match(/^\s*HTTPSProxy\s*:\s*(\S+)/m)?.[1]
  const port = scutilOutput.match(/^\s*HTTPSPort\s*:\s*(\d+)/m)?.[1]
  return host && port ? `http://${host}:${port}` : null
}

async function readMacSystemHttpsProxy(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 })
    return parseSystemHttpsProxy(stdout)
  } catch {
    // scutil missing or slow — nothing to do.
    return null
  }
}

/**
 * Hand the agent the macOS system proxy.
 *
 * `agy` is a Go program: it honours `HTTPS_PROXY` and ignores the system proxy
 * settings. A Clash/Surge setup that only switches on the system proxy would
 * leave it unable to reach Google at all, while the rest of the machine works.
 * A proxy env of the user's own always wins.
 */
async function patchAntigravityEnv(env: Record<string, string>): Promise<Record<string, string>> {
  if (process.platform !== 'darwin') return env
  const alreadySet = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
  if (alreadySet.some((key) => env[key]?.trim())) return env

  cachedSystemProxy ??= readMacSystemHttpsProxy().finally(() => {
    cachedSystemProxy = undefined
  })
  const proxy = await cachedSystemProxy
  if (!proxy) return env
  // The commands the agent runs inherit this; keep local servers off the proxy.
  const noProxy = env.NO_PROXY?.trim() || env.no_proxy?.trim() || 'localhost,127.0.0.1,::1'
  return { ...env, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: noProxy }
}

/**
 * `Run mcp_visual_html_render` → `mcp__visual__html_render`.
 *
 * One process serves every conversation of a workspace, and it keeps their
 * same-named MCP servers apart by renaming all but the first:
 * `mcp_visual_689c86ad_html_render`. Undo both, so tool cards recognise the call
 * and nobody is asked to approve a name with a hash in it.
 */
export function antigravityToolTitle(title: string, mcpServers: readonly string[]): string {
  const call = title.match(/^(?:Run )?mcp_(.+)$/)?.[1]
  if (!call) return title
  // Longest first: `docs_api` must not be read as server `docs`, tool `api_…`.
  for (const server of [...mcpServers].sort((a, b) => b.length - a.length)) {
    if (!call.startsWith(`${server}_`)) continue
    const tool = call.slice(server.length + 1).replace(/^[0-9a-f]{8}_(?=.)/, '')
    if (tool) return `mcp__${server}__${tool}`
  }
  return title
}

/**
 * `agy` reads hooks from `.agents/hooks.json` of every workspace folder. A folder
 * of our own, added for this process only, leaves the user's folders and
 * `~/.gemini` alone (checked on 1.6.2).
 */
export async function antigravityToolHookArgs(command: string): Promise<string[]> {
  const dir = path.join(
    tmpdir(),
    `operon-antigravity-${createHash('sha256').update(command).digest('hex').slice(0, 12)}`,
  )
  await mkdir(path.join(dir, '.agents'), { recursive: true, mode: 0o700 })
  const hooks = { operon: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command, timeout: 10 }] }] } }
  await writeFile(path.join(dir, '.agents', 'hooks.json'), JSON.stringify(hooks), { mode: 0o600 })
  return ['--add-dir', dir]
}

export const ANTIGRAVITY_CONFIG: AcpProviderConfig = {
  providerId: 'antigravity',
  cliId: 'antigravity',
  label: 'Antigravity',
  logo: 'antigravity',
  // No `--process-per-session`: the docs call it required for HTTP MCP servers
  // (all of operon's own are), and without it `initialize` advertises no
  // `mcpCapabilities.http`, but `session/new` connects them all the same
  // (google-antigravity/antigravity-cli#1604, checked on 1.5.22). With it every
  // conversation costs another ~200MB worker. If HTTP MCP tools ever go missing
  // after a CLI update, this is the first thing to put back.
  agentArgs: ['acp'],
  toolHookArgs: antigravityToolHookArgs,
  patchEnv: patchAntigravityEnv,
  // Straight off the `session/new` response's `availableModes`.
  modes: [
    { id: 'default', name: 'Default', description: 'Ask before edits and commands' },
    { id: 'accept-edits', name: 'Accept edits', description: 'Approve file edits in the workspace without asking' },
    { id: 'auto', name: 'Auto', description: 'Approve edits and safe commands; ask before irreversible actions' },
    { id: 'plan', name: 'Plan', description: 'Plan carefully before executing a task' },
  ],
  hostBypassMode: {
    id: 'bypassPermissions',
    name: 'Bypass',
    description: 'Operon automatically approves tool requests, including edits, commands and MCP calls.',
  },
  // Keep old chats on their existing permission policy. Bypass is opt-in.
  modeAliases: { auto_edit: 'accept-edits', yolo: 'auto' },
  defaultModeId: 'default',
  defaultModelId: ANTIGRAVITY_DEFAULT_MODEL_ID,
  features: {
    permissions: true,
    // `promptCapabilities` advertises image + embeddedContext.
    attachments: true,
    injection: true,
    steer: true,
    sessionResume: true,
  },
  // A second `session/prompt` mid-turn steers: agy answers the first one and
  // carries on with the same run, tools included. It refuses one while a
  // permission or question is waiting (checked on 1.5.22).
  steering: { usageEndsResponse: true },
  // Each model step carries `messageId: "step-<index>"` and ends with
  // `usage_update` (or a tool call). Mid-stream retries start a fresh step
  // without settling the previous one, leaving truncated prose unless replaced.
  supersedeUnsettledMessage: true,
  questionToolTitle: 'Run ask_question',
  modelProbe: 'session',
  probeModelEfforts: true,
  extractModels: extractAntigravityModels,
  toolTitle: antigravityToolTitle,
  permissionMcpTool({ title, rawInput }) {
    if (!rawInput || typeof rawInput !== 'object' || !('ServerName' in rawInput) || !('ToolName' in rawInput)) return
    const { ServerName: server, ToolName: tool } = rawInput
    if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool) return
    if (title === `MCP Tool ${tool}`) return { server, tool }
  },
  // Predates ACP's `systemPrompt`: the server reads instructions from
  // `_meta.antigravity.systemPrompt.append` on session/new|load|resume, and
  // says so in its initialize `_meta`. Older servers that don't advertise it
  // keep getting the first-prompt preamble.
  systemPromptMeta: (instructions, initialize) => {
    const meta = initialize.agentCapabilities?._meta
    const antigravity = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).antigravity : undefined
    const systemPrompt =
      antigravity && typeof antigravity === 'object' ? (antigravity as Record<string, unknown>).systemPrompt : undefined
    const append =
      systemPrompt && typeof systemPrompt === 'object' ? (systemPrompt as Record<string, unknown>).append : undefined
    return append === true ? { antigravity: { systemPrompt: { append: instructions } } } : undefined
  },
}
