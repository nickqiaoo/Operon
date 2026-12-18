/**
 * Projection of a scoped row of chats. The id is always the actual Chat id.
 * Closed rows keep their scope for historical access control.
 */

export type ChatScopeKind = 'app' | 'slack' | 'telegram' | 'linear' | 'task' | 'thread'

export type ChatChannelKind = 'channel' | 'dm'

export type ScopedChatStatus = 'offline' | 'idle' | 'active' | 'completed'

export interface ScopedChat {
  id: number
  agentId: number

  scopeKind: ChatScopeKind
  /**
   * scope_key encoding by scopeKind:
   *   app    → String(channel.id)
   *   slack  → source_channel (Slack channel id)
   *   telegram → source_channel (TG chat id)
   *   linear → Linear agent_session_id (also stored in agent_session_id col)
   *   task   → String(task.id)
   *   thread → String(root message id) — the agent's session for one channel thread
   */
  scopeKey: string
  scopeDisplayName: string | null
  channelKind: ChatChannelKind

  projectId: number | null
  workspaceId: number | null
  closedAt: number | null
  firstStartedAt: number | null
  status: ScopedChatStatus

  /** Original provider installation for historical IM chats. */
  imProviderInstanceId: number | null
  /** Linear-only: external Linear agentSession id. */
  agentSessionId: string | null

  /**
   * Scope-specific extension fields (low-frequency; hot fields are own columns).
   *   slack/tg: { selfUserId?, selfBotId? }
   *   linear:   { linearIssueId?, linearIssueIdentifier?, linearOrgId? }
   */
  metadata: Record<string, unknown> | null

  createdAt: number
  updatedAt: number
}

export interface UpsertScopedChatInput {
  agentId: number
  scopeKind: ChatScopeKind
  scopeKey: string
  scopeDisplayName?: string | null
  channelKind?: ChatChannelKind
  projectId?: number | null
  workspaceId?: number | null
  firstStartedAt?: number | null
  status?: ScopedChatStatus
  imProviderInstanceId?: number | null
  agentSessionId?: string | null
  metadata?: Record<string, unknown> | null
}

export interface UpdateScopedChatInput {
  scopeDisplayName?: string | null
  projectId?: number | null
  workspaceId?: number | null
  firstStartedAt?: number | null
  status?: ScopedChatStatus
  imProviderInstanceId?: number | null
  agentSessionId?: string | null
  metadata?: Record<string, unknown> | null
}

export interface ListScopedChatsQuery {
  scopeKind?: ChatScopeKind
  agentId?: number
  projectId?: number | null
  imProviderInstanceId?: number
  status?: ScopedChatStatus
}
