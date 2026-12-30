import { specChatRef, type SpecChatStorage } from '../services/spec/chats.js'
import { taskSubtreeIds } from '../../../shared/task-tree.js'
import { SPEC_STAGES } from '../../../shared/spec.js'
import { withTaskExecution } from '../services/task-execution.js'
import { subscribeWorkflowEvents } from '../services/workflow/hub.js'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type {
  ChatStorageAdapter,
  ScopedChatStorageAdapter,
  ChannelStorageAdapter,
  NotificationStorageAdapter,
  ProjectStorageAdapter,
  TaskStorageAdapter,
} from '../storage/interface.js'
import {
  dispatchProjectTask,
  wakeTaskChat,
  ProjectTaskError,
  TaskBlockedError,
  SpecDesignChangedError,
} from '../services/channel/agent-orchestrator.js'
import { CoordinatorError } from '../storage/coordinators.js'
import { dispatchTaskConversation } from '../services/task-conversation.js'
import { broadcastTask } from '../services/task-events.js'
import { onTaskEvent } from '../services/channel-bus.js'
import { commentOnTaskAsHuman, updateTaskAsHuman } from '../services/task-human-actions.js'
import { sanitizeTaskAttachments } from '../services/task-attachments.js'
import { placeholderTaskTitle, startTaskTitleGeneration } from '../services/task-title.js'
import {
  SubtaskProposalError,
  confirmSubtaskProposal,
  dismissSubtaskProposal,
  type ConfirmedItemInput,
} from '../services/task-subtasks.js'
import {
  type CreateTaskInput,
  type CreateTaskLabelInput,
  type ListTasksQuery,
  type TaskPriority,
  type TaskStatus,
  type TaskWorkspaceMode,
  type UpdateTaskInput,
} from '../types/task.js'

function parseConfirmedItems(raw: unknown): ConfirmedItemInput[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item): ConfirmedItemInput[] => {
    if (!item || typeof item !== 'object') return []
    const { title, description, assignedAgentId, workspaceMode } = item as Record<string, unknown>
    const mode = parseWorkspaceMode(workspaceMode)
    if (typeof title !== 'string' || typeof assignedAgentId !== 'number' || !mode) {
      throw new SubtaskProposalError('Every sub-task needs a title, an agent and a workspace.')
    }
    return [
      { title, description: typeof description === 'string' ? description : '', assignedAgentId, workspaceMode: mode },
    ]
  })
}

function parseWorkspaceMode(raw: unknown): TaskWorkspaceMode | undefined {
  return raw === 'new' || raw === 'shared' ? raw : undefined
}

const STATUSES: TaskStatus[] = ['todo', 'in_progress', 'needs_input', 'in_review', 'done', 'cancelled']

/** `?projectId=` → that project; absent (or not a positive id) → every project, for the global board. */
function projectScope(raw: string | undefined): number | undefined {
  const id = parseInt(raw ?? '', 10)
  return Number.isFinite(id) && id > 0 ? id : undefined
}

/**
 * Project-level task routes (the "local Linear" board). Mounted at /api/tasks.
 * Project scope is passed via ?projectId= (query) or the request body, matching
 * the convention used elsewhere (e.g. /api/agents/:id/stop?projectId=). The
 * list reads (tasks, labels, stream) take no projectId for every project.
 */
export function taskRoutes(
  storage: TaskStorageAdapter &
    NotificationStorageAdapter &
    ChannelStorageAdapter &
    Pick<ScopedChatStorageAdapter, 'getChatScope'> &
    Pick<ProjectStorageAdapter, 'getProject'> &
    Partial<SpecChatStorage> &
    Partial<Pick<ChatStorageAdapter, 'coordinators'>>,
) {
  function detailForBoard(id: number) {
    const detail = storage.taskDetail(id)
    const task = withTaskExecution(
      storage,
      detail && { ...detail, children: detail.children.map((child) => withTaskExecution(storage, child)) },
    )
    if (task?.sourceChatId == null || task.specStage != null || !storage.getWorkspace) return task
    const sourceChat = specChatRef(
      {
        getWorkspace: (workspaceId) => storage.getWorkspace!(workspaceId),
        getChatMeta: (chatId) => storage.getChatMeta?.(chatId),
      },
      task.sourceChatId,
      null,
    )
    return { ...task, sourceChat }
  }
  const router = new Hono()

  // ---- Labels (registered before /:id so 'labels' is never parsed as an id) ----

  router.get('/labels', (c) => {
    return c.json({ labels: storage.taskListLabelDefs(projectScope(c.req.query('projectId'))) })
  })

  router.post('/labels', async (c) => {
    const input = await c.req.json<CreateTaskLabelInput>()
    if (!input.projectId || !input.name?.trim()) {
      return c.json({ error: 'projectId and name required' }, 400)
    }
    return c.json({ label: storage.taskCreateLabelDef(input) })
  })

  // ---- Live board / activity feed stream (SSE) ----
  // Registered before /:id so 'stream' is never parsed as an id.
  router.get('/stream', (c) => {
    const projectId = projectScope(c.req.query('projectId')) ?? null
    return streamSSE(c, async (stream) => {
      let closed = false
      stream.onAbort(() => {
        closed = true
      })
      const unsub = onTaskEvent(projectId, (event) => {
        if (closed) return
        stream
          .writeSSE({ data: JSON.stringify({ ...event, task: withTaskExecution(storage, event.task) }) })
          .catch(() => {})
      })
      const unsubWorkflow = subscribeWorkflowEvents(null, (event) => {
        if (closed || !['agent', 'started', 'settled'].includes(event.event.kind)) return
        for (const run of storage.specRunList(SPEC_STAGES)) {
          if (run.workflowRunId !== event.runId) continue
          const task = storage.taskGet(run.taskId)
          if (task && (projectId == null || task.projectId === projectId)) {
            const item = withTaskExecution(storage, { ...task, labels: storage.taskGetLabels(task.id) })
            stream.writeSSE({ data: JSON.stringify({ type: 'task_upsert', task: item }) }).catch(() => {})
          }
        }
      })
      try {
        // A reconnect gets a fresh snapshot so missed stop/start events cannot
        // leave a stale running animation on screen.
        for (const task of storage.taskList({ projectId: projectId ?? undefined, includeArchived: true })) {
          if (closed) break
          await stream.writeSSE({
            data: JSON.stringify({ type: 'task_upsert', task: withTaskExecution(storage, task) }),
          })
        }
        while (!closed) {
          await new Promise<void>((resolve) => setTimeout(resolve, 1000))
        }
      } finally {
        unsub()
        unsubWorkflow()
      }
    })
  })

  // ---- Tasks ----

  router.get('/', (c) => {
    const query: ListTasksQuery = { projectId: projectScope(c.req.query('projectId')) }
    const status = c.req.query('status')
    if (status && STATUSES.includes(status as TaskStatus)) query.status = status as TaskStatus
    const assignee = c.req.query('assignee')
    if (assignee) query.assignedAgentId = parseInt(assignee, 10)
    const label = c.req.query('label')
    if (label) query.labelId = parseInt(label, 10)
    const priority = c.req.query('priority')
    if (priority) query.priority = parseInt(priority, 10) as TaskPriority
    const includeArchived = c.req.query('includeArchived')
    if (includeArchived === '1' || includeArchived === 'true') query.includeArchived = true
    return c.json({ tasks: storage.taskList(query).map((task) => withTaskExecution(storage, task)) })
  })

  router.post('/', async (c) => {
    const input = await c.req.json<Partial<CreateTaskInput>>()
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    const description = typeof input.description === 'string' ? input.description : ''
    if (!input.projectId) return c.json({ error: 'projectId required' }, 400)
    // A blank title is generated from the description; images alone say nothing to title.
    if (!title && !description.trim()) return c.json({ error: 'title or description required' }, 400)
    const auto = !title
    const task = storage.taskCreate({
      ...input,
      // Source chat provenance may only be set by the validated Project or Spec path.
      sourceChatId: null,
      projectId: input.projectId,
      title: auto ? placeholderTaskTitle(description) : title,
      titleSource: auto ? 'auto' : 'user',
      attachments: sanitizeTaskAttachments(input.attachments),
      workspaceMode: parseWorkspaceMode(input.workspaceMode),
    })
    if (auto) void startTaskTitleGeneration(storage, task.id)
    broadcastTask(storage, task.id)
    return c.json({ task: detailForBoard(task.id) })
  })

  /**
   * "Which task owns this worktree?" — lets a workspace that was created by
   * Dispatch link back to the task it came from. A plain workspace has no task,
   * which is a normal answer (`{ task: null }`), not a 404.
   */
  router.get('/by-workspace/:workspaceId', (c) => {
    const workspaceId = parseInt(c.req.param('workspaceId'), 10)
    if (!Number.isFinite(workspaceId)) return c.json({ error: 'Invalid workspaceId' }, 400)
    return c.json({ task: storage.taskGetByWorkspace(workspaceId) })
  })

  /**
   * "Which task was this conversation dispatched for?" — the chat-level answer
   * for a task that runs in a workspace it does not own (shared mode), where
   * /by-workspace has nothing to say. `{ task: null }` for any other chat.
   */
  router.get('/by-chat/:chatId', (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    if (!Number.isFinite(chatId)) return c.json({ error: 'Invalid chatId' }, 400)
    const conversation = storage.taskGetByConversation(chatId)
    if (conversation) return c.json({ task: conversation })
    const binding = storage.getChatScope(chatId)
    const taskId = binding?.scopeKind === 'task' && binding.closedAt == null ? parseInt(binding.scopeKey, 10) : NaN
    return c.json({ task: Number.isFinite(taskId) ? storage.taskGet(taskId) : null })
  })

  router.get('/:id', (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const detail = detailForBoard(id)
    if (!detail) return c.json({ error: 'Not found' }, 404)
    return c.json({ task: detail })
  })

  router.patch('/:id', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const existing = storage.taskGet(id)
    if (!existing) return c.json({ error: 'Not found' }, 404)
    const body = (await c.req.json<UpdateTaskInput & { actorName?: string }>()) ?? {}
    const { actorName, ...updates } = body
    if (updates.attachments !== undefined) updates.attachments = sanitizeTaskAttachments(updates.attachments)
    if (updates.workspaceMode !== undefined) {
      const mode = parseWorkspaceMode(updates.workspaceMode)
      if (!mode) return c.json({ error: 'workspaceMode must be "new" or "shared"' }, 400)
      // Where a task runs is chosen before it runs; moving a live session is not this.
      if (mode !== existing.workspaceMode && existing.executionChatId != null) {
        return c.json({ error: 'The task has already been dispatched; its workspace cannot change' }, 409)
      }
      updates.workspaceMode = mode
    }
    const res = await updateTaskAsHuman(storage, existing, updates, actorName?.trim() || 'You')
    if (!res.ok) return c.json(res.body as Record<string, unknown>, res.status)
    return c.json({ task: detailForBoard(id) })
  })

  router.post('/:id/archive', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const existing = storage.taskGet(id)
    if (!existing) return c.json({ error: 'Not found' }, 404)
    const body = await c.req
      .json<{ archived?: boolean; actorName?: string }>()
      .catch(() => ({}) as { archived?: boolean; actorName?: string })
    const archived = body.archived !== false // default to archiving
    storage.taskSetArchived(id, archived, { type: 'human', name: body.actorName?.trim() || 'You' })
    const projectTasks = storage.taskList({ projectId: existing.projectId, includeArchived: true })
    const subtreeIds = taskSubtreeIds(projectTasks, id)
    // Restoring brings back only the descendants archived along with the task;
    // the ones still archived didn't change.
    const tasks = projectTasks.filter((task) => subtreeIds.has(task.id) && (archived || task.archivedAt == null))
    for (const task of tasks) broadcastTask(storage, task.id)
    return c.json({ task: detailForBoard(id), tasks })
  })

  router.post('/:id/dispatch', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const task = storage.taskGet(id)
    if (!task) return c.json({ error: 'Not found' }, 404)
    type DispatchBody = {
      assignedAgentId?: number
      workspaceMode?: unknown
      workspaceId?: unknown
      providerId?: unknown
      model?: unknown
      effort?: unknown
      modeId?: unknown
      logicalProjectId?: unknown
    }
    const body = await c.req.json<DispatchBody>().catch(() => ({}) as DispatchBody)
    const { providerId, model, effort, modeId } = body
    if (typeof providerId === 'string' && providerId) {
      if (typeof model !== 'string' || !model) return c.json({ error: 'Choose a model' }, 400)
      try {
        await dispatchTaskConversation(id, {
          providerId,
          model,
          effort: typeof effort === 'string' && effort ? effort : undefined,
          modeId: typeof modeId === 'string' && modeId ? modeId : undefined,
          workspaceMode: parseWorkspaceMode(body.workspaceMode),
          workspaceId: typeof body.workspaceId === 'number' ? body.workspaceId : undefined,
          logicalProjectId: typeof body.logicalProjectId === 'string' ? body.logicalProjectId : undefined,
        })
      } catch (e) {
        if (e instanceof CoordinatorError) return c.json({ error: e.message, code: e.code }, e.status)
        if (e instanceof TaskBlockedError) return c.json({ error: e.message }, 409)
        return c.json({ error: e instanceof Error ? e.message : 'dispatch failed' }, 500)
      }
      return c.json({ task: detailForBoard(id) })
    }
    const agentId = body.assignedAgentId ?? task.assignedAgentId
    if (!agentId) {
      return c.json({ error: 'assignedAgentId required — task is unassigned' }, 400)
    }
    const workspaceMode = parseWorkspaceMode(body.workspaceMode)
    const workspaceId = typeof body.workspaceId === 'number' ? body.workspaceId : undefined
    try {
      await dispatchProjectTask(id, agentId, undefined, { workspaceMode, workspaceId })
    } catch (e) {
      if (e instanceof TaskBlockedError || e instanceof SpecDesignChangedError || e instanceof ProjectTaskError)
        return c.json({ error: e.message }, 409)
      return c.json({ error: e instanceof Error ? e.message : 'dispatch failed' }, 500)
    }
    return c.json({ task: detailForBoard(id) })
  })

  router.post('/:id/comments', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const task = storage.taskGet(id)
    if (!task) return c.json({ error: 'Not found' }, 404)
    const body = await c.req.json<{ body?: string; actorName?: string; attachments?: unknown }>()
    const text = typeof body.body === 'string' ? body.body : ''
    const attachments = sanitizeTaskAttachments(body.attachments)
    if (!text.trim() && attachments.length === 0) return c.json({ error: 'body or attachments required' }, 400)
    return c.json(commentOnTaskAsHuman(storage, task, text, body.actorName?.trim() || undefined, attachments))
  })

  // A sub-task proposal from the task's agent, completed and confirmed (or
  // dismissed) by the person: each item needs an agent and a workspace.
  router.post('/:id/proposals/:activityId', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const activityId = parseInt(c.req.param('activityId'), 10)
    const task = storage.taskGet(id)
    if (!task) return c.json({ error: 'Not found' }, 404)
    type ProposalBody = { action?: unknown; items?: unknown; actorName?: unknown }
    const body = await c.req.json<ProposalBody>().catch(() => ({}) as ProposalBody)
    const actorName = typeof body.actorName === 'string' && body.actorName.trim() ? body.actorName.trim() : 'You'
    try {
      if (body.action === 'dismiss') {
        dismissSubtaskProposal(storage, task, activityId, actorName)
      } else if (body.action === 'confirm') {
        await confirmSubtaskProposal(storage, task, activityId, parseConfirmedItems(body.items), actorName)
      } else {
        return c.json({ error: 'action must be "confirm" or "dismiss"' }, 400)
      }
    } catch (e) {
      if (e instanceof SubtaskProposalError) return c.json({ error: e.message }, e.status)
      return c.json({ error: e instanceof Error ? e.message : 'proposal failed' }, 500)
    }
    return c.json({ task: detailForBoard(id) })
  })

  // A comment that arrived from Linear / GitHub by someone other than the
  // task's owner was only recorded (design.md §8.5). The owner forwards it to
  // the agent from the desktop, deliberately.
  router.post('/:id/activities/:activityId/send-to-agent', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const activityId = parseInt(c.req.param('activityId'), 10)
    const task = storage.taskGet(id)
    if (!task) return c.json({ error: 'Not found' }, 404)
    const activity = storage.taskGetActivity(id, activityId)
    if (!activity || activity.kind !== 'comment') return c.json({ error: 'Comment not found' }, 404)
    if (activity.meta?.sent === true) return c.json({ error: 'Already sent' }, 409)
    if (task.executionChatId == null) return c.json({ error: 'Task has no agent session' }, 409)
    const source = activity.meta?.source === 'github_pr' ? 'GitHub' : 'Linear'
    const woke = await wakeTaskChat(
      task.executionChatId,
      `From ${activity.actorName} on ${source} (forwarded by the task owner):\n\n${activity.body}`,
    )
    storage.taskAppendActivity(id, {
      kind: 'system',
      actorType: 'system',
      actorName: 'system',
      body: `Sent ${activity.actorName}'s comment to the agent`,
      meta: { event: 'comment.forwarded', author: activity.actorName, forwardedActivityId: activityId },
    })
    broadcastTask(storage, id)
    return c.json({ woke })
  })

  return router
}
