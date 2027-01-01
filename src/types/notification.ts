// Mirrors server/src/types/notification.ts. The user notification inbox — a
// cross-project attention feed. Distinct from OS-notification settings
// (src/stores/notification-store.ts).

import type { ChannelUnread } from './channel'

export type NotificationKind =
  | 'chat_complete'
  | 'bot_message'
  | 'chat_needs_input'
  | 'task_in_review'
  /** A task's agent is blocked on the user (approval, question, a decision it asked for). */
  | 'task_needs_input'
  | 'task_done'
  | 'task_failed'
  /** A task's agent finished a turn without moving the task (e.g. it answered a comment). */
  | 'task_reply'
  | 'sdd_gate'
  | 'spec_gate'
  | 'spec_blocked'
  | 'cron_done'
  | 'workflow_approval'
  | 'device_paired'
  /** The personal assistant spoke up on its own (a schedule, a heartbeat finding, a task it ran). */
  | 'assistant_message'
  /** One of the assistant's workers is blocked on a permission card. */
  | 'assistant_approval'

export type NotificationSeverity = 'action' | 'info'

export interface Notification {
  id: number
  kind: NotificationKind
  severity: NotificationSeverity
  projectId: number | null
  workspaceId: number | null
  chatId: number | null
  taskId: number | null
  agentId: number | null
  title: string
  body: string | null
  sourceKey: string
  readAt: number | null
  archivedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface UnreadCounts {
  /** Inbox only; assistant notifications have their own destination. */
  total: number
  action: number
  assistantTotal?: number
  assistantAction?: number
}

export function isAssistantNotification(notification: Notification): boolean {
  return notification.kind === 'assistant_message' || notification.kind === 'assistant_approval'
}

/** SSE payloads pushed on /api/inbox/stream. */
export type InboxEvent =
  | { type: 'notification_upsert'; notification: Notification }
  | { type: 'notification_read'; ids: number[] }
  | { type: 'notification_archive'; ids: number[] }
  | ({ type: 'counts' } & UnreadCounts)
  /** One channel's unread for the person changed (a new agent message, or read elsewhere). */
  | { type: 'channel_unread'; unread: ChannelUnread }
  /** A device asked this machine for access, or such a request ended. */
  | { type: 'device_requests' }
