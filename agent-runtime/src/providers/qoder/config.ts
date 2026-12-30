import { nativeCliEntry } from '../../local-cli.js'
import type { McpServerConfig } from '@qoder-ai/qoder-agent-sdk'
import type { RuntimeContext } from '../../context.js'
import type { ProviderDescriptor, RuntimeMcpServers, SessionOptions } from '../../types.js'
import { sdkAllowedTools } from '../../utils/mcp-approval.js'
import type { QoderEffort, QoderMode, QoderRuntimeSettings } from './types.js'

/** `RuntimeHost.resolveBinary` id; the executable itself is `qodercli`. */
export const QODER_CLI_ID = 'qoder'

export const DEFAULT_MODE_ID: QoderMode = 'default'
export const DEFAULT_EFFORT: QoderEffort = 'medium'

export const QODER_MODES: ProviderDescriptor['modes'] = [
  { id: 'default', name: 'Default', description: 'Standard permission prompts' },
  { id: 'auto', name: 'Auto', description: 'Qoder auto-approves safe actions, asks when risky' },
  { id: 'acceptEdits', name: 'Accept Edits', description: 'Auto-accept file edits' },
  { id: 'plan', name: 'Plan', description: 'Plan without writing code' },
  { id: 'bypassPermissions', name: 'Bypass', description: 'Skip all permission prompts' },
  { id: 'dontAsk', name: "Don't Ask", description: 'Only use pre-approved tools' },
]

export const QODER_THINKING_LEVELS: ProviderDescriptor['thinkingLevels'] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'xHigh' },
  { id: 'max', name: 'Max' },
]

export const QODER_SLASH_COMMANDS: ProviderDescriptor['slashCommands'] = [
  { name: 'compact', description: 'Compact conversation history', type: 'command' },
]

const QODER_MODE_IDS = new Set<string>(QODER_MODES.map((mode) => mode.id))

export function resolveQoderMode(modeId?: string): QoderMode {
  return modeId && QODER_MODE_IDS.has(modeId) ? (modeId as QoderMode) : DEFAULT_MODE_ID
}

export function resolveQoderEffort(level?: string): QoderEffort {
  switch (level) {
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return level
    default:
      return DEFAULT_EFFORT
  }
}

/** MCP loads lazily here (session.ts): the model finds a tool through mcp_list / mcp_get first. */
export function toQoderMcpServers(servers?: RuntimeMcpServers): Record<string, McpServerConfig> | undefined {
  if (!servers) return undefined
  return Object.fromEntries(
    Object.entries(servers).map(([name, { alwaysLoadTools, ...server }]) => [
      name,
      alwaysLoadTools?.length
        ? { ...server, tools: alwaysLoadTools.map((tool) => ({ name: tool, alwaysLoad: true })) }
        : server,
    ]),
  )
}

export function buildQoderRuntimeSettings(params: SessionOptions, ctx: RuntimeContext): QoderRuntimeSettings {
  const cliPath = ctx.resolveBinary(QODER_CLI_ID)
  if (!cliPath) {
    throw new Error('Qoder CLI not configured. Install it from qoder.com or set the path in Settings.')
  }

  // The host's session instructions. Resume does not restore an earlier append
  // (the CLI rebuilds its system prompt per invocation), so it is re-passed on
  // every session creation — same contract as Claude Code.
  const append = params.instructions?.trim()

  return {
    modelId: params.model?.trim() ?? '',
    cwd: params.cwd,
    mode: resolveQoderMode(params.mode),
    effort: resolveQoderEffort(params.effort),
    resume: params.resume,
    forkFrom: params.fork,
    ...(params.writableDirs?.length ? { additionalDirectories: [...params.writableDirs] } : {}),
    pathToQoderCLIExecutable: nativeCliEntry(cliPath),
    ...(params.coordinationOnly
      ? { coordinationOnly: true, ...(params.allowFileTools && { allowFileTools: true }) }
      : {}),
    allowedTools: sdkAllowedTools(params),
    mcpServers: toQoderMcpServers(params.mcpServers),
    env: ctx.env(params.env),
    systemPrompt: append ? { type: 'preset', preset: 'qodercli', append } : undefined,
  }
}
