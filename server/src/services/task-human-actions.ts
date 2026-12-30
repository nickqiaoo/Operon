import { AgentInbox } from '../storage/agent-inbox.js'
import type { ChatStorageAdapter, NotificationStorageAdapter, TaskStorageAdapter } from '../storage/interface.js'
import type { Task, TaskActivity, TaskAttachment, UpdateTaskInput } from '../types/task.js'
import { isValidTaskTransition } from '../types/task.js'
import {
  completeTaskAfterHumanReview,
  maybeAutoDispatchTask,
  maybeAutoIntegrate,
  ProjectTaskError,
  projectOfTask,
  scheduleTask,
} from './channel/agent-orchestrator.js'
import { broadcastTask } from './task-events.js'
import { notifyTaskStatusChange } from './notification-service.js'
import { mirrorHumanComment } from '../gateway/surfaces/surface-sync.js'
import { taskAttachmentFiles } from './task-attachments.js'

/**
 * What the user does to a board task — from the task UI (routes/task.ts), or through the personal
 * assistant on their behalf. One path, so both get the same gates and side effects: Done merges
 * first, in_progress starts the assignee, a comment wakes the task's agent.
 */

export type HumanTaskStorage = TaskStorageAdapter &
  NotificationStorageAdapter &
  Pick<ChatStorageAdapter, 'coordinators'>

export type HumanTaskResult = { ok: true } | { ok: false; status: 400 | 409; body: unknown }

export async function updateTaskAsHuman(
  storage: HumanTaskStorage,
  existing: Task,
  updates: UpdateTaskInput,
  actorName: string,
): Promise<HumanTaskResult> {
  const id = existing.id
  if (
    existing.specStage != null &&
    updates.assignedAgentId !== undefined &&
    updates.assignedAgentId !== existing.assignedAgentId
  ) {
    return { ok: false, status: 409, body: { error: 'Use Switch agent in the Spec to change its coordinator' } }
  }
  if (
    updates.assignedAgentId != null &&
    updates.assignedAgentId !== existing.assignedAgentId &&
    existing.specStage == null
  ) {
    const project = projectOfTask({
      id,
      parentTaskId: updates.parentTaskId !== undefined ? updates.parentTaskId : existing.parentTaskId,
    })
    if (project)
      return { ok: false, status: 409, body: { error: new ProjectTaskError(existing.number, project).message } }
  }
  if (updates.status !== undefined && !isValidTaskTransition(existing.status, updates.status)) {
    return { ok: false, status: 400, body: { error: `Invalid transition: ${existing.status} → ${updates.status}` } }
  }
  if (updates.status !== undefined) {
    // Human Done is the review sign-off. It performs the required merge first:
    // spec tickets merge into the change branch; ordinary tasks and spec parents
    // merge their branch into the default branch. Only then is the task marked done.
    if (updates.status === 'done') {
      const res = await completeTaskAfterHumanReview(id, { type: 'human', id: null, name: actorName })
      if (!res.ok) return { ok: false, status: 409, body: { error: res.reason } }
      notifyTaskStatusChange(storage, existing, 'done', existing.status)
      return { ok: true }
    }
  }
  storage.taskUpdate(id, updates, { type: 'human', name: actorName })
  broadcastTask(storage, id)
  if (updates.status !== undefined) {
    // Inbox: human moved the task (e.g. → in_review, cancelled).
    notifyTaskStatusChange(storage, existing, updates.status, existing.status)
  }
  // Moving a task to in_progress with an assignee should actually start it
  // running in its worktree — not just flip a DB field (guarded inside).
  if (updates.status === 'in_progress') {
    void maybeAutoDispatchTask(id).catch((err) => console.error('[Task] auto-dispatch after update failed:', err))
  } else if (updates.status === 'in_review') {
    // Review-ready only; a spec ticket's reviewer starts here.
    void maybeAutoIntegrate(id, updates.status, { type: 'human', id: null, name: actorName }).catch((err) =>
      console.error('[Task] auto-integrate after update failed:', err),
    )
  }
  return { ok: true }
}

/**
 * `actorName`: who wrote it, as given; unset reads as "You" on the task and "the human" to its agent.
 * `attachments`: images pasted into the comment (already sanitized); the agent receives them as files.
 */
export function commentOnTaskAsHuman(
  storage: HumanTaskStorage,
  task: Task,
  body: string,
  actorName?: string,
  attachments: TaskAttachment[] = [],
): { activity: TaskActivity; woke: boolean } {
  const name = actorName || 'You'
  const store = storage.coordinators
  const append = () => {
    const activity = storage.taskAppendActivity(task.id, {
      kind: 'comment',
      actorType: 'human',
      actorName: name,
      body,
      meta: attachments.length > 0 ? { attachments } : null,
    })
    const chatId = task.executionChatId
    if (!store || chatId == null || storage.taskGet(task.id)?.executionChatId !== chatId) return { activity }
    const commenter = actorName || 'the human'
    const images =
      attachments.length > 0
        ? `${body.trim() ? '\n' : ''}(${attachments.length} image${attachments.length > 1 ? 's' : ''} attached to this comment — included with this message.)`
        : ''
    // Just the comment: this text is the user bubble in the task's chat. How to
    // answer it lives in the task session's instructions (TASK_COMMENT_PROMPT),
    // and the session already holds the task, so there is nothing to re-read.
    const notification = `[New comment on task #${task.number} from ${commenter}]: ${body.trim()}${images}`
    const key = 'task/comment/' + activity.id
    new AgentInbox(store.db).enqueue('task', chatId, key, { notification, files: taskAttachmentFiles(attachments) })
    return { activity, key, chatId }
  }
  const { activity, key, chatId } = store ? store.write(append) : append()
  if (store && key && chatId != null) {
    void scheduleTask(store, chatId, key).catch((err) => console.warn('[Task] Comment delivery failed', task.id, err))
  }
  broadcastTask(storage, task.id)
  // The same note shows up on the Linear issue, if the task has one.
  if (body.trim()) mirrorHumanComment(task.id, name, body)

  return { activity, woke: key != null }
}
