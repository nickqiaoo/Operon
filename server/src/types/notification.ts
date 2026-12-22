// User-facing notification inbox — a cross-project "attention center".
// Collects completion / needs-you events from workspace chats and dispatched
// tasks.

export type NotificationKind =
  | 'chat_complete'
  | 'bot_message'
  | 'chat_needs_input'
  | 'task_in_review'
  /** A task's agent is blocked on the user (approval, question, a decision it asked for). */
  | 'task_needs_input'
  | 'task_done'
  | 'task_failed'
  /**
   * A task's agent finished a turn without moving the task (it answered a
   * comment, or stopped short of handing in). Severity follows the task: still
   * in review → 'action'. Written over the task's own `task:<id>` row.
   */
  | 'task_reply'
  | 'sdd_gate'
  /** An OperonSpec waits on the user at a gate (design ready, change ready to sign). */
  | 'spec_gate'
  /** An OperonSpec cannot go on by itself: a ticket blocked, or its design does not hold. */
  | 'spec_blocked'
  | 'cron_done'
  | 'workflow_approval'
  | 'device_paired'
  /** The personal assistant spoke up on its own (a schedule, a heartbeat finding, a task it ran). */
  | 'assistant_message'
  /** One of the assistant's workers is blocked on a permission card. */
  | 'assistant_approval'

/** 'action' = needs you (blocking). 'info' = done, FYI. Drives the badge. */
export type NotificationSeverity = 'action' | 'info'

export interface Notification {
  id: number
  kind: NotificationKind
  severity: NotificationSeverity
  /** Deep-link target — filled per source type; the rest stay null. */
  projectId: number | null
  workspaceId: number | null
  chatId: number | null
  taskId: number | null
  agentId: number | null
  title: string
  body: string | null
  /** Coalescing key: one live row per source (e.g. 'chat:42' | 'task:17'). */
  sourceKey: string
  readAt: number | null
  archivedAt: number | null
  createdAt: number
  updatedAt: number
}

/** Input to notify() — upserts by sourceKey and re-unreads the row. */
export interface NotifyInput {
  /** Local sender artwork, used solely for the system notification. */
  icon?: import('../../../shared/notification-sender.js').NotificationIcon
  kind: NotificationKind
  severity: NotificationSeverity
  sourceKey: string
  title: string
  body?: string | null
  projectId?: number | null
  workspaceId?: number | null
  chatId?: number | null
  taskId?: number | null
  agentId?: number | null
  /**
   * Set false to record/refresh the inbox row without relaying a phone push.
   * For repeat events on a source the user has already been notified about —
   * the row should stay current, but a second buzz says nothing new.
   * Irrelevant for 'info', which never pushes at all.
   */
  push?: boolean
}

export interface ListNotificationsQuery {
  /** Filter by severity; omitted = all. */
  severity?: NotificationSeverity
  /** Only unread rows (read_at IS NULL). */
  unreadOnly?: boolean
  /** Keyset pagination: return rows with id < cursor. */
  cursor?: number
  /** Page size (default 50). */
  limit?: number
}

export interface UnreadCounts {
  /** Unread + visible inbox rows, excluding the assistant. */
  total: number
  /** Unread + visible + severity 'action' — the red badge count. */
  action: number
  /** Separate destination; optional for older clients and storage adapters. */
  assistantTotal?: number
  assistantAction?: number
}
