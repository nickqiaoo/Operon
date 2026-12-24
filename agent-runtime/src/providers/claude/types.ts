import type {
  McpServerConfig,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { ApprovalOption, RuntimeForkSource, RuntimeToolHook } from '../../types.js'

export type ClaudeThinkingLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface ClaudeRuntimeSettings {
  modelId: string
  cwd: string
  permissionMode: PermissionMode
  thinkingLevel: ClaudeThinkingLevel
  fastMode?: boolean
  resume?: string
  /** Set for a side chat: branch off this session instead of starting a new one. */
  forkFrom?: RuntimeForkSource
  /** Outside `cwd`, treated as part of it (`SessionOptions.writableDirs`). */
  additionalDirectories?: string[]
  pathToClaudeCodeExecutable: string
  settingSources: Array<'user' | 'project' | 'local'>
  persistSession: boolean
  includePartialMessages: boolean
  enableFileCheckpointing: boolean
  allowDangerouslySkipPermissions: boolean
  coordinationOnly?: boolean
  /** With `coordinationOnly`: keep the file tools (`SessionOptions.allowFileTools`). */
  allowFileTools?: boolean
  allowedTools?: string[]
  disallowedTools?: string[]
  mcpServers?: Record<string, McpServerConfig>
  env?: Record<string, string | undefined>
  systemPrompt?: string | { type: 'preset'; preset: 'claude_code'; append?: string }
  extraArgs?: Record<string, string | null>
  toolHook?: RuntimeToolHook
}

export interface ToolStreamState {
  name: string
  lastSerializedInput?: string
  inputStarted: boolean
  inputClosed: boolean
  callEmitted: boolean
  parentToolCallId?: string | null
  hasAssistantSnapshot?: boolean
}

export interface PendingApproval {
  toolCallId: string
  toolName: string
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
  /** What the approval card offers (see ./approval-options.ts). */
  options: ApprovalOption[]
  resolve: (decision: PermissionResult) => void
}

export interface ClaudeMappedPrompt {
  messagesPrompt: string
  systemPrompt?: string
  warnings?: string[]
  streamingContentParts: SDKUserMessage['message']['content']
  hasImageParts: boolean
}
