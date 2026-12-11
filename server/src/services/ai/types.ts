import type { UIMessage } from 'ai'
import type { ChatType } from '../../types/chat.js'

export interface AiChatRequest {
  requestId?: string
  chatId?: number
  messages: UIMessage[]
  modelId?: string
  modeId?: string
  thinkingLevel?: string
  serviceTier?: 'fast'
  providerId?: string
  workspaceId?: number
  /** Selected for the first message of an Operon chat. Later turns use the stored binding. */
  localEnvironmentCwd?: string
  additionalSshEnvironmentIds?: string[]
  sshEnvironmentId?: string
  /** When true, the latest user message is set as an active thread goal (codex). */
  asGoal?: boolean
  tp?: ChatType
  /** Title for the chat this request creates (a board task's session is named after its task). Ignored for an existing chat. */
  title?: string
  skipSnapshot?: boolean
  /**
   * Which first-party agent-comm MCP servers this session gets, and the context
   * they need. Absent for plain chat sessions (cronjob / canvas / interactive IM).
   */
  agentContext?: AgentMcpContext
  /**
   * Session-scoped instructions (agent persona / collaboration rules) layered
   * onto the provider's own system prompt. Callers must re-derive and pass this
   * on EVERY startChat — providers bake it at session creation and resume does
   * not restore a previous value. Do NOT send it as a system-role message; the
   * runtime providers ignore those.
   */
  instructions?: string
  /**
   * Extra environment variables to merge into the runtime env on session
   * start. Bakes in at session creation time — toggling values mid-session
   * has no effect; caller must Reset the session for changes to apply.
   */
  env?: Record<string, string>
}

/**
 * The agent-comm MCP context for a session. Each field drives one first-party
 * MCP server's mounting/config; forwarded as a unit to buildMcpServersForCli.
 */
export interface AgentMcpContext {
  /**
   * Workspace directory this session runs in. Baked into the Workflow MCP URL so
   * the tool's sub-agent dispatch knows where to spawn provider sessions. Set by
   * chat-flow at session-build time (it has the resolved cwd in scope).
   */
  cwd?: string
  /**
   * The operon conversation this session belongs to (= `chats.id`). Injects the
   * operonrepl MCP (Computer Use / Browser Use) and scopes it: operonrepl forks a
   * kernel per session, and the kernel keeps `globalThis` across turns (that is
   * how `agent.browsers` is reused), so two conversations must never share one.
   *
   * It is also what Browser Use reports as `operonSessionId`, which is how the
   * IAB backend keeps each conversation's browser tabs apart.
   */
  chatId?: number
  /** With projectId, injects the workspace chat + task board MCP. */
  agentId?: number
  projectId?: number
  /** True for a mate/IM-bridge session: injects the IM chat MCP instead of workspace chat/task board. */
  imBridge?: boolean
  /**
   * Channel this session is bound to (channel-scoped agent sessions). Threaded
   * to the taskboard MCP so the board derives its channel from the session
   * context instead of trusting a model-supplied id.
   */
  channelId?: number
  /**
   * Thread this session is bound to (a thread session within `channelId`).
   * Scopes workspace_chat to that thread: check_messages reads the thread, and
   * the thread tools (update_thread) act on it.
   */
  threadRootId?: number
  /**
   * Direct workspace chat this session IS (interactive user chat). Threaded to
   * the taskboard MCP so `spec_start` can start a spec from this chat and
   * deliver its results back here. Mutually exclusive with channelId. When set,
   * the session is given the taskboard MCP (but not workspace_chat) and the
   * spec hint.
   */
  sourceChatId?: number
}

export interface ChatRecordState {
  chatId: number
  sessionId?: string
}

export type ApprovalResponseSnapshot = {
  approvalId: string
  approved: boolean
  reason?: string
  state: string
}

export type AssistantContinuationState = {
  assistantIndex: number
  assistantMessage: UIMessage
}

export type PreparedMetadataState = {
  hasExplicitMetadata: boolean
}

export interface StartChatOptions {
  onChatRecord?: (chatId: number) => void
  /** Merged into the persisted assistant message's metadata. Used by compact to
   *  stamp `{ compact: true }` on the summary message so it can be located later. */
  assistantMetadata?: Record<string, unknown>
  /** When true, the user message is NOT persisted to DB before streaming.
   *  Only the assistant response is saved (via persistAssistantMessage).
   *  This prevents orphaned user messages if the stream fails mid-way —
   *  used by compact to avoid leaving a huge prompt in DB on partial failure. */
  skipUserMessagePersistence?: boolean
  /** Raise user-inbox notifications for this turn (pending approvals →
   *  chat_needs_input). Set only by the user-facing workspace-chat path
   *  (handleChat) — background turns (cron/canvas/channel/task) stay silent. */
  notifyInbox?: boolean
  /** Sees every runtime part of the turn, after the chat's own handling — a
   *  workflow sub-agent's chat answers some approvals itself (see dispatch.ts). */
  onPart?: (part: import('@operon/agent-runtime').RuntimeStreamPart) => void
  /**
   * False keeps the turn's reply off every surface: nobody can attach to its
   * stream (compact's summary, which is about to replace the transcript it would
   * otherwise appear in). The chat still shows as busy while it runs.
   */
  visible?: boolean
}

export interface CompactRequest {
  chatId: number
  modelId: string
  providerId?: string
  workspaceId?: number
}

export type PermissionOutcomeKind = 'allow' | 'deny' | 'allowAlways'

export type PermissionOutcome =
  | PermissionOutcomeKind
  | {
      outcome: PermissionOutcomeKind
      reason?: string
      updatedInput?: Record<string, unknown>
      /** Which of the request's `options` the person picked (see `ApprovalOption`). */
      optionId?: string
    }

export type FileMessagePartWithContent = Extract<UIMessage['parts'][number], { type: 'file' }> & {
  content?: string
}
