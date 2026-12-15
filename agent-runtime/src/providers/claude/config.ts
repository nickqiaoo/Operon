import type { McpServerConfig, PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import type { RuntimeContext } from '../../context.js'
import type { ProviderDescriptor, SessionOptions } from '../../types.js'
import type { ClaudeRuntimeSettings, ClaudeThinkingLevel } from './types.js'

/** CLI alias: clear overrides / use account or org recommended model. */
export const DEFAULT_MODEL_ID = 'default'
export const DEFAULT_MODE_ID = 'default'
export const DEFAULT_THINKING_LEVEL: ClaudeThinkingLevel = 'high'

/**
 * Claude Code model aliases pass through unchanged. Only empty / missing values
 * fall back to DEFAULT_MODEL_ID. Live options come from CLI init — do not keep
 * a static model table that will drift (e.g. missing `fable`).
 */
export function normalizeModelId(modelId?: string): string {
  const trimmed = modelId?.trim()
  return trimmed ? trimmed : DEFAULT_MODEL_ID
}

export const CLAUDE_SERVICE_TIERS: ProviderDescriptor['serviceTiers'] = [
  { id: 'fast', name: 'Fast', description: 'Prioritize faster responses' },
]

export const CLAUDE_MODES: ProviderDescriptor['modes'] = [
  { id: 'default', name: 'Default', description: 'Standard permission prompts' },
  // 'auto' — Claude decides per action whether to run it or ask. Whether a
  // given model supports it is advertised by the CLI as ModelInfo.supportsAutoMode
  // (via query.supportedModels()); we don't query that and expose 'auto' for all
  // models. Passes straight through as a PermissionMode.
  { id: 'auto', name: 'Auto', description: 'Claude auto-approves safe actions, asks when risky' },
  { id: 'acceptEdits', name: 'Accept Edits', description: 'Auto-accept file edits' },
  { id: 'plan', name: 'Plan', description: 'Plan without writing code' },
  { id: 'bypassPermissions', name: 'Bypass', description: 'Skip all permission prompts' },
  { id: 'dontAsk', name: "Don't Ask", description: 'Only use pre-approved tools' },
]

export const CLAUDE_THINKING_LEVELS: ProviderDescriptor['thinkingLevels'] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'xHigh' },
  { id: 'max', name: 'Max' },
]

export const CLAUDE_SLASH_COMMANDS: ProviderDescriptor['slashCommands'] = [
  { name: 'compact', description: 'Compact conversation history', type: 'command' },
]

/**
 * The host's session instructions (persona / collab rules). Baked into the preset append at settings-build time — the warm query reads
 * systemPrompt once at creation, and resume does NOT restore a previous append
 * (the CLI rebuilds the system prompt from the current invocation), so the
 * host re-passes instructions on every session creation.
 */
function buildSystemPromptAppend(instructions?: string): string | undefined {
  return instructions?.trim() || undefined
}

function resolvePermissionMode(modeId?: string): PermissionMode {
  return (modeId ?? DEFAULT_MODE_ID) as PermissionMode
}

function resolveThinkingLevel(level?: string): ClaudeThinkingLevel {
  switch (level) {
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return level
    default:
      return DEFAULT_THINKING_LEVEL
  }
}

/**
 * Operon's own infrastructure tools (memory, external agents, chat, task board,
 * agent messaging): auto-approved so the host's plumbing never raises a prompt.
 * Shared with the other Claude-SDK-shaped providers (Qoder), which name MCP
 * tools the same way.
 *
 * The servers that are wholly the host's own are allowed by server name
 * (`mcp__<server>` matches every tool on it): a list of tool names went stale
 * each time one was added — channel agents stalled on approvals for
 * open_thread / update_thread and the newer taskboard tools, with nobody
 * watching the chat to answer. The per-tool names below stay for clients that
 * only match exact names.
 */
export const OPERON_INFRA_ALLOWED_TOOLS = [
  'mcp__memory',
  'mcp__workspace_chat',
  'mcp__taskboard',
  'mcp__im_chat',
  'mcp__team_inbox',
  'mcp__memory__memory_search',
  'mcp__memory__memory_upsert',
  'mcp__external_agent__helper_start',
  'mcp__external_agent__helper_continue',
  'mcp__external_agent__helper_stop',
  'mcp__external_agent__helper_list',
  'mcp__external_agent__bot_memory',
  'mcp__external_agent__bot_day_note',
  'mcp__external_agent__memory_search',
  'mcp__bot_notes__bot_day_note',
  'mcp__bot_notes__helper_report_progress',
  'mcp__external_agent__external_agent_run',
  'mcp__external_agent__external_agent_list_models',
  'mcp__external_agent__external_agent_send',
  'mcp__external_agent__external_agent_status',
  'mcp__external_agent__external_agent_stop',
  'mcp__workspace_chat__send_message',
  'mcp__workspace_chat__check_messages',
  'mcp__workspace_chat__read_history',
  'mcp__workspace_chat__list_server',
  'mcp__workspace_chat__open_thread',
  'mcp__workspace_chat__list_threads',
  'mcp__workspace_chat__update_thread',
  'mcp__taskboard__list_project_tasks',
  'mcp__taskboard__get_project_task',
  'mcp__taskboard__create_project_task',
  'mcp__taskboard__dispatch_project_task',
  'mcp__taskboard__update_project_task',
  'mcp__taskboard__comment_project_task',
  // im_chat is the mate agent's reply channel to humans; treat it as
  // infra (like memory), not a user-decision point. Without this, every
  // message the agent sends back would raise an approval prompt.
  'mcp__im_chat__send_message',
  'mcp__im_chat__check_messages',
  'mcp__im_chat__read_history',
  // team_inbox is point-to-point agent-to-agent messaging. Treat as infra
  // so collaboration does not require user approval on every message.
  'mcp__team_inbox__send_to_agent',
  'mcp__team_inbox__inbox_check',
  'mcp__team_inbox__inbox_read_history',
  'mcp__team_inbox__list_team_peers',
  'mcp__team_inbox__list_agents',
]

export function buildClaudeEnv(ctx: RuntimeContext, sessionEnv?: Record<string, string | undefined>): Record<string, string> {
  // Identify our own client and override inherited sdk-* labels. Community
  // measurements report higher subscription usage for those labels:
  // https://github.com/anthropics/claude-code/issues/97074#issuecomment-6426128541
  return { ...ctx.env(sessionEnv), CLAUDE_CODE_ENTRYPOINT: 'operon' }
}

export function buildClaudeRuntimeSettings(params: SessionOptions, ctx: RuntimeContext): ClaudeRuntimeSettings {
  const cliPath = ctx.resolveBinary('claude-code')
  if (!cliPath) {
    throw new Error('Claude Code CLI not configured. Set the path in Settings.')
  }

  const systemPromptAppend = buildSystemPromptAppend(params.instructions)
  const permissionMode = resolvePermissionMode(params.mode)
  const thinkingLevel = resolveThinkingLevel(params.effort)
  const env = buildClaudeEnv(ctx, params.env)

  return {
    modelId: normalizeModelId(params.model),
    cwd: params.cwd,
    permissionMode,
    thinkingLevel,
    fastMode: params.serviceTier === 'fast' ? true : undefined,
    resume: params.resume,
    forkFrom: params.fork,
    ...(params.writableDirs?.length ? { additionalDirectories: [...params.writableDirs] } : {}),
    pathToClaudeCodeExecutable: cliPath,
    settingSources: ['user', 'project', 'local'],
    persistSession: true,
    includePartialMessages: true,
    enableFileCheckpointing: true,
    // Always on: maps to `--allow-dangerously-skip-permissions`, which only makes
    // bypass *reachable* (the active mode still comes from `permissionMode`).
    // Without it a live session can't be switched into bypass mid-conversation.
    allowDangerouslySkipPermissions: true,
    ...(params.coordinationOnly ? { coordinationOnly: true } : {}),
    allowedTools: [...OPERON_INFRA_ALLOWED_TOOLS],
    disallowedTools: permissionMode === 'bypassPermissions' ? ['EnterPlanMode'] : [],
    mcpServers: params.mcpServers as Record<string, McpServerConfig> | undefined,
    env,
    systemPrompt: systemPromptAppend
      ? {
          type: 'preset',
          preset: 'claude_code',
          append: systemPromptAppend,
        }
      : undefined,
    extraArgs: { 'replay-user-messages': null },
  }
}
