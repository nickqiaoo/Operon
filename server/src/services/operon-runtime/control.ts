import type { HarnessSession } from 'operon-agents'
import type { CronHandle } from 'operon-agents/advanced'
import { rosterForSession, type PeersRosterDTO } from './peers.js'

/**
 * The operon agent's runtime control surface, exposed to the chat UI's Agent
 * panel. Each method is a thin, serializable wrapper over a `HarnessSession`
 * capability — the same facade the harness exposes (MCP / cron / background
 * tasks / subagents / skills / plugins). Adding a capability = one `case` here +
 * a panel section in the desktop chat UI.
 *
 * Transport-agnostic: `session-ops.agentControl(chatId, method, params)` calls
 * in, JSON comes out. `params`/return are JSON-serializable so this stays usable
 * over any boundary (the desktop chat panel drives it via an HTTP route). Wire
 * DTOs are declared here; element types are derived from the harness method
 * returns so we never depend on a type's exact re-export path.
 */

type BackgroundManager = NonNullable<HarnessSession['background']>
type McpServerView = ReturnType<NonNullable<HarnessSession['mcp']>['list']>[number]
type CronTask = ReturnType<CronHandle['listTasks']>[number]
type BackgroundTaskInfo = ReturnType<BackgroundManager['list']>[number]
type SubagentRecord = ReturnType<BackgroundManager['listSubagents']>[number]
type SkillSummary = ReturnType<HarnessSession['skills']['listSkills']>[number]
type PluginSummary = ReturnType<HarnessSession['plugins']['summaries']>[number]

// ── DTOs ───────────────────────────────────────────────────────────────────
export interface OperonMcpServerDTO {
  name: string
  transport: 'stdio' | 'http' | 'custom'
  status: 'pending' | 'connected' | 'failed' | 'disabled' | 'needs-auth'
  error?: string
}

export interface OperonCronTaskDTO {
  id: string
  cron: string
  prompt: string
  createdAt: number
  recurring: boolean
  lastFiredAt?: number
  nextFireAt: number | null
}

export interface OperonBackgroundTaskDTO {
  taskId: string
  kind: 'process' | 'agent' | 'question' | 'workflow' | 'code' | 'mcp'
  description: string
  status: 'running' | 'completed' | 'failed' | 'paused' | 'timed_out' | 'killed' | 'lost'
  startedAt: number
  endedAt: number | null
  stopReason?: string
  outputIncomplete?: boolean
  /** The tool call that started it — how a chat's tool row finds its task. */
  toolCallId?: string
  // kind-specific extras (flattened; present only for the matching kind)
  command?: string
  /**
   * No `pid`. A background command is driven by a CommandStarter, not a process
   * handle — sandbox transports have no honest pid to report — so the framework
   * stopped exposing one. Nothing here read it.
   */
  exitCode?: number | null
  /** Set on a Monitor's task: its stdout is an event stream, each batch a notice to the model. */
  monitor?: OperonMonitorInfoDTO
  agentId?: string
  subagentType?: string
  questionCount?: number
  workflowName?: string
  runId?: string
}

export interface OperonMonitorInfoDTO {
  /** Event batches that reached the conversation. */
  eventsDelivered: number
  /** Batches the rate limit dropped. */
  eventsSuppressed: number
  timeoutMs: number
  /** Why the watch ended, when the monitor ended it rather than the command exiting. */
  endedBy?: 'expired' | 'too_much_output'
}

export interface OperonSubagentDTO {
  agentId: string
  type: string
  address: string
  description?: string
  background: boolean
  status: 'running' | 'completed' | 'error' | 'paused' | 'cancelled' | 'lost'
  createdAt: number
  updatedAt: number
}

/** One tool an MCP server exposes, as the panel shows it. */
export interface OperonMcpToolDTO {
  name: string
  description?: string
}

export interface OperonSkillDTO {
  name: string
  description: string
  /** Where it came from: `project` | `user` | `extra` | `builtin`. */
  source: string
  /** Absolute path of the skill's own file — what makes a row openable. */
  path?: string
  type?: string
  disableModelInvocation?: boolean
}

export interface OperonSessionExtensionDTO {
  id: string
  /** Services (other extensions' `create` results) this one consumes. */
  uses: string[]
  /** Built-in, by-value extensions vs. file extensions the user loaded. */
  builtin: boolean
}

export type { PeersRosterDTO }

export interface OperonPluginDTO {
  id: string
  displayName: string
  version?: string
  enabled: boolean
  state: 'ok' | 'error'
  skillCount: number
  mcpServerCount: number
  enabledMcpServerCount: number
  hasErrors: boolean
  /** How it was installed: `local-path` | `zip-url` | `github`. */
  source: string
  /** The install spec the user typed (a path, a URL, `owner/repo`). */
  originalSource?: string
  /** Set for a github install — enough to open the repo. */
  github?: { owner: string; repo: string }
}

/**
 * Dispatch one control method against the session's harness. Throws on an
 * unknown method or bad params; the caller (session-ops) turns that into an
 * error reply.
 */
export async function operonAgentControl(
  harness: HarnessSession,
  method: string,
  params: unknown,
): Promise<unknown> {
  switch (method) {
    // ── MCP ──
    case 'mcp.list':
      return { servers: (harness.mcp?.list() ?? []).map(toMcpDTO) }
    case 'mcp.tools':
      return { tools: ((await harness.mcp?.listTools(readString(params, 'name'))) ?? []).map(toMcpToolDTO) }
    case 'mcp.reconnect':
      await requireMcp(harness).reconnect(readString(params, 'name'))
      return { ok: true }

    // ── Cron ──
    // Cron moved off the session facade onto the extension channel: the local
    // deployment profile attaches `cronExtension()`, and hosts drive it through
    // `extensionHandle('cron')`. A session without the extension (server profile)
    // reports cron as unavailable instead of silently no-oping.
    case 'cron.list': {
      const cron = cronHandle(harness)
      return { tasks: cron.listTasks().map((t) => toCronDTO(t, cron.getNextFireTime(t.id))) }
    }
    case 'cron.create': {
      const cron = cronHandle(harness)
      const task = cron.addTask({
        cron: readString(params, 'cron'),
        prompt: readString(params, 'prompt'),
        recurring: readBool(params, 'recurring') ?? true,
      })
      return { task: toCronDTO(task, cron.getNextFireTime(task.id)) }
    }
    case 'cron.delete':
      return { deleted: cronHandle(harness).removeTask(readString(params, 'id')) }

    // ── Background tasks ──
    case 'tasks.list': {
      const tasks = requireBackground(harness).list(false)
      return { tasks: tasks.map(toBackgroundDTO) }
    }
    case 'tasks.output': {
      const manager = requireBackground(harness)
      const taskId = readString(params, 'taskId')
      const raw = (params as Record<string, unknown>).cursor
      const cursor = raw === undefined ? undefined : readString(params, 'cursor')
      if (cursor && cursor.length > 64) throw new Error('Invalid task output cursor')
      const source = await manager.outputSource(taskId)
      const max = 16 * 1024
      if (cursor !== undefined) {
        const page = await source.read(cursor, max)
        if (!page.followable) throw new Error('This task has no incremental output')
        return { output: page.content, nextCursor: page.nextCursor, replace: page.replace === true, hasMore: page.hasMore === true }
      }
      const snapshot = await source.snapshot(max)
      return { output: snapshot.content, nextCursor: snapshot.nextCursor, replace: true, hasMore: false }
    }
    case 'tasks.detach': {
      const manager = requireBackground(harness)
      const id = readString(params, 'toolCallId')
      const executionId = readString(params, 'executionId')
      return manager.requestDetach(id, executionId)
    }
    case 'tasks.stop': {
      const task = await requireBackground(harness).stop(
        readString(params, 'taskId'),
        readOptionalString(params, 'reason'),
      )
      return { task: task ? toBackgroundDTO(task) : null }
    }

    // ── Subagents ──
    case 'subagents.list':
      return { subagents: (harness.background?.listSubagents() ?? []).map(toSubagentDTO) }

    // ── Skills ──
    case 'skills.list':
      return { skills: harness.skills.listSkills().map(toSkillDTO) }
    case 'skills.activate': {
      const args = readOptionalString(params, 'args')
      const result = await harness.skills.activateSkill({
        name: readString(params, 'name'),
        ...(args ? { args } : {}),
      })
      return { activationId: result.activationId, skillName: result.skillName }
    }

    // ── Plugins ──
    case 'plugins.list':
      return { plugins: harness.plugins.summaries().map(toPluginDTO) }
    case 'plugins.setEnabled':
      await harness.plugins.setEnabled(readString(params, 'id'), readBool(params, 'enabled') ?? false)
      return { ok: true }
    case 'plugins.setMcpEnabled':
      await harness.plugins.setMcpServerEnabled(
        readString(params, 'id'),
        readString(params, 'server'),
        readBool(params, 'enabled') ?? false,
      )
      return { ok: true }
    case 'plugins.install':
      return { plugin: toPluginDTO(await harness.plugins.installSummary(readString(params, 'source'))) }
    case 'plugins.remove':
      await harness.plugins.remove(readString(params, 'id'))
      return { ok: true }
    case 'plugins.reload':
      await harness.plugins.reload()
      return { ok: true }

    // ── Extensions (per-session view; management is the chat-less /api/extensions route) ──
    case 'extensions.list':
      return { extensions: harness.attachedExtensions().map(toSessionExtensionDTO) }

    // ── Peers / teams ──
    case 'peers.list':
      return rosterForSession(harness.id)

    default:
      throw new Error(`Unknown agent control method: ${method}`)
  }
}

function cronHandle(harness: HarnessSession): CronHandle {
  const handle = harness.extensionHandle<CronHandle>('cron')
  if (!handle) throw new Error('Cron is not available for this session (cron extension not attached)')
  return handle
}

// `mcp` / `background` are probe accessors (undefined when the capability is off); these
// operations act on one server or task, so a missing capability is an error, not an empty list.
function requireMcp(harness: HarnessSession): NonNullable<HarnessSession['mcp']> {
  const mcp = harness.mcp
  if (!mcp) throw new Error('MCP is not available for this session')
  return mcp
}

function requireBackground(harness: HarnessSession): BackgroundManager {
  const background = harness.background
  if (!background) throw new Error('Background tasks are not available for this session')
  return background
}

// ── mappers ──────────────────────────────────────────────────────────────
/** Extensions operon registers by value. File extensions such as Teams come from the marketplace. */
const BUILTIN_EXTENSION_IDS = new Set(['cron'])

function toSessionExtensionDTO(e: { readonly id: string; readonly uses: readonly string[] }): OperonSessionExtensionDTO {
  return { id: e.id, uses: [...e.uses], builtin: BUILTIN_EXTENSION_IDS.has(e.id) }
}

function toMcpDTO(v: McpServerView): OperonMcpServerDTO {
  return {
    name: v.name,
    transport: v.transport,
    status: v.status,
    ...(v.error ? { error: v.error } : {}),
  }
}

function toMcpToolDTO(t: { name: string; description?: string }): OperonMcpToolDTO {
  return { name: t.name, ...(t.description ? { description: t.description } : {}) }
}

function toCronDTO(t: CronTask, nextFireAt: number | null): OperonCronTaskDTO {
  return {
    id: t.id,
    cron: t.cron,
    prompt: t.prompt,
    createdAt: t.createdAt,
    recurring: t.recurring ?? false,
    ...(t.lastFiredAt !== undefined ? { lastFiredAt: t.lastFiredAt } : {}),
    nextFireAt,
  }
}

function toBackgroundDTO(t: BackgroundTaskInfo): OperonBackgroundTaskDTO {
  const base: OperonBackgroundTaskDTO = {
    taskId: t.taskId,
    kind: t.kind,
    description: t.description,
    status: t.status,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    ...('outputIncomplete' in t && t.outputIncomplete === true ? { outputIncomplete: true } : {}),
    ...(t.stopReason ? { stopReason: t.stopReason } : {}),
    ...(t.toolCallId ? { toolCallId: t.toolCallId } : {}),
  }
  if (t.kind === 'process') {
    const monitor = t.monitor
    return {
      ...base,
      command: t.command,
      exitCode: t.exitCode,
      ...(monitor
        ? {
            monitor: {
              eventsDelivered: monitor.eventsDelivered,
              eventsSuppressed: monitor.eventsSuppressed,
              timeoutMs: monitor.timeoutMs,
              ...(monitor.endedBy ? { endedBy: monitor.endedBy } : {}),
            },
          }
        : {}),
    }
  }
  if (t.kind === 'agent') {
    return {
      ...base,
      ...(t.agentId ? { agentId: t.agentId } : {}),
      ...(t.subagentType ? { subagentType: t.subagentType } : {}),
    }
  }
  if (t.kind === 'question') {
    return { ...base, questionCount: t.questionCount }
  }
  if (t.kind === 'workflow') {
    return {
      ...base,
      ...(t.workflowName ? { workflowName: t.workflowName } : {}),
      ...(t.runId ? { runId: t.runId } : {}),
    }
  }
  return base
}

function toSubagentDTO(s: SubagentRecord): OperonSubagentDTO {
  return {
    agentId: s.agentId,
    type: s.type,
    address: s.address,
    ...(s.description ? { description: s.description } : {}),
    background: s.background,
    status: s.status,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  }
}

function toSkillDTO(s: SkillSummary): OperonSkillDTO {
  return {
    name: s.name,
    description: s.description,
    source: String(s.source),
    ...(s.path ? { path: s.path } : {}),
    ...(s.type ? { type: s.type } : {}),
    ...(s.disableModelInvocation !== undefined ? { disableModelInvocation: s.disableModelInvocation } : {}),
  }
}

function toPluginDTO(p: PluginSummary): OperonPluginDTO {
  return {
    id: p.id,
    displayName: p.displayName,
    ...(p.version ? { version: p.version } : {}),
    enabled: p.enabled,
    state: p.state,
    skillCount: p.skillCount,
    mcpServerCount: p.mcpServerCount,
    enabledMcpServerCount: p.enabledMcpServerCount,
    hasErrors: p.hasErrors,
    source: String(p.source),
    ...(p.originalSource ? { originalSource: p.originalSource } : {}),
    // The repo a github-installed plugin came from — enough to open it.
    ...(p.github ? { github: { owner: p.github.owner, repo: p.github.repo } } : {}),
  }
}

// ── param readers ────────────────────────────────────────────────────────
function readString(params: unknown, key: string): string {
  const value = (params as Record<string, unknown> | null | undefined)?.[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`agent control: missing string param '${key}'`)
  }
  return value
}

function readOptionalString(params: unknown, key: string): string | undefined {
  const value = (params as Record<string, unknown> | null | undefined)?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function readBool(params: unknown, key: string): boolean | undefined {
  const value = (params as Record<string, unknown> | null | undefined)?.[key]
  return typeof value === 'boolean' ? value : undefined
}
