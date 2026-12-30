import { parseWslPath, toWslPath } from '../../local-cli.js'
import { sdkAllowedTools } from '../../utils/mcp-approval.js'
import type { McpServerConfig, PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import type { RuntimeContext } from '../../context.js'
import type { ProviderDescriptor, RuntimeMcpServers, SessionOptions } from '../../types.js'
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

/** `alwaysLoad` also makes the CLI wait (5s at most) for the server before the first request. */
export function toClaudeMcpServers(servers?: RuntimeMcpServers): Record<string, McpServerConfig> | undefined {
  if (!servers) return undefined
  return Object.fromEntries(
    Object.entries(servers).map(([name, { alwaysLoadTools, ...server }]) => [
      name,
      alwaysLoadTools?.length ? { ...server, alwaysLoad: true } : server,
    ]),
  )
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

export function buildClaudeEnv(
  ctx: RuntimeContext,
  sessionEnv?: Record<string, string | undefined>,
): Record<string, string> {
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
  const wsl = parseWslPath(cliPath)
  const agentPath = (value: string) => (wsl ? toWslPath(value, wsl.distro) : value)

  return {
    modelId: normalizeModelId(params.model),
    cwd: agentPath(params.cwd),
    permissionMode,
    thinkingLevel,
    fastMode: params.serviceTier === 'fast' ? true : undefined,
    resume: params.resume,
    forkFrom: params.fork,
    ...(params.writableDirs?.length ? { additionalDirectories: params.writableDirs.map(agentPath) } : {}),
    pathToClaudeCodeExecutable: cliPath,
    settingSources: ['user', 'project', 'local'],
    persistSession: true,
    includePartialMessages: true,
    enableFileCheckpointing: true,
    // Always on: maps to `--allow-dangerously-skip-permissions`, which only makes
    // bypass *reachable* (the active mode still comes from `permissionMode`).
    // Without it a live session can't be switched into bypass mid-conversation.
    allowDangerouslySkipPermissions: true,
    ...(params.coordinationOnly
      ? { coordinationOnly: true, ...(params.allowFileTools && { allowFileTools: true }) }
      : {}),
    allowedTools: sdkAllowedTools(params),
    disallowedTools: permissionMode === 'bypassPermissions' ? ['EnterPlanMode'] : [],
    mcpServers: toClaudeMcpServers(params.mcpServers),
    env,
    systemPrompt: systemPromptAppend
      ? {
          type: 'preset',
          preset: 'claude_code',
          append: systemPromptAppend,
        }
      : undefined,
    extraArgs: { 'replay-user-messages': null },
    toolHook: params.toolHook,
  }
}
