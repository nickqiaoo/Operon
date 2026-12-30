import { activityAttachments } from '../task-attachments.js'
import { proposeSubtasks, SubtaskProposalError, type ProposedItemInput } from '../task-subtasks.js'
import type {
  ScopedChatStorageAdapter,
  ChannelStorageAdapter,
  NotificationStorageAdapter,
  ProjectStorageAdapter,
  TaskStorageAdapter,
} from '../../storage/interface.js'
import { broadcastTask } from '../task-events.js'
import { notifyTaskStatusChange } from '../notification-service.js'
import { mirrorAgentComment } from '../../gateway/surfaces/surface-sync.js'
import { submitPullRequest } from '../../gateway/surfaces/pull-request-tool.js'
import type { CreatedTaskRef } from '@shared/taskboard/tools'
import { maybeAutoDispatchTask, maybeAutoIntegrate, projectOfTask } from '../channel/agent-orchestrator.js'
import {
  isValidTaskTransition,
  type Task,
  type TaskActivity,
  type TaskPriority,
  type TaskStatus,
  type TaskWorkspaceMode,
} from '../../types/task.js'
import { getChatStorage } from '../ai/state.js'
import { isReviewedTicket } from '../spec/build-run.js'
import { SPEC_FILES, specDir } from '../spec/files.js'
import { taskProjectRules } from '../coordinator/task-rules.js'

/** Where a get_project_task page starts (1-based line) and how many lines it may hold. */
export interface TaskPageRequest {
  offset?: number
  limit?: number
}

/** Lines per page unless the agent asks for fewer (or more, up to the cap). */
const TASK_PAGE_LINES = 200
const TASK_PAGE_MAX_LINES = 1000
/** Characters per page whatever the line count, so one call never floods the context. */
const TASK_PAGE_CHARS = 12_000
/** A longer line (a description pasted without breaks) is cut into lines of this width. */
const TASK_LINE_WIDTH = 2_000

/**
 * One page of a task's text. A task that fits is returned untouched; a longer one
 * comes back a page at a time with line numbers fixed across calls, where its
 * sections start, and the offset to pass for the next page.
 */
export function pageTaskText(text: string, taskNumber: number, page: TaskPageRequest = {}): string {
  const lines = text.split('\n').flatMap((line) => {
    if (line.length <= TASK_LINE_WIDTH) return [line]
    const parts: string[] = []
    for (let i = 0; i < line.length; i += TASK_LINE_WIDTH) parts.push(line.slice(i, i + TASK_LINE_WIDTH))
    return parts
  })
  const offset = Math.max(1, Math.floor(page.offset ?? 1))
  const limit = Math.min(TASK_PAGE_MAX_LINES, Math.max(1, Math.floor(page.limit ?? TASK_PAGE_LINES)))
  if (offset === 1 && lines.length <= limit && text.length <= TASK_PAGE_CHARS) return text
  if (offset > lines.length) return `Task #${taskNumber} has ${lines.length} lines; offset ${offset} is past the end.`

  const shown: string[] = []
  let chars = 0
  for (let n = offset; n <= lines.length && shown.length < limit; n++) {
    const line = lines[n - 1]
    if (shown.length > 0 && chars + line.length > TASK_PAGE_CHARS) break
    shown.push(`${n}\t${line}`)
    chars += line.length + 1
  }
  const last = offset + shown.length - 1
  const sections = lines
    .map((line, i) => (line.startsWith('## ') ? `${line.slice(3)} L${i + 1}` : null))
    .filter((x): x is string => x != null)
  const footer = [
    `[Task #${taskNumber}: lines ${offset}–${last} of ${lines.length}.${sections.length ? ` Sections: ${sections.join(', ')}.` : ''}]`,
    last < lines.length
      ? `[More below — call get_project_task(task: ${taskNumber}, offset: ${last + 1}) to continue.]`
      : '[End of task.]',
  ]
  return [...shown, '', ...footer].join('\n')
}

/** Images reach the agent as files on the message that carried them, never through this text. */
function imageNote(count: number): string {
  return `(${count} image${count > 1 ? 's' : ''} attached — sent to you as files with the dispatch or comment message)`
}

/**
 * A tool result that carries a machine-readable payload beside the prose. The
 * prose goes to the model; `structured` goes into the MCP result's
 * `structuredContent`, so the UI never has to parse English to learn what
 * happened. Tools that have nothing structured to say just return a string.
 */
export interface ToolResult {
  text: string
  structured?: CreatedTaskRef
  /**
   * Marks a tool-level failure. Per the MCP spec these belong in the result with
   * `isError: true` — NOT as a protocol error — so the model can see what went
   * wrong and correct itself, while a client can still tell success from refusal.
   */
  isError?: boolean
}

/** The agents a board task can be handed to, one per line. Hidden system agents are not among them. */
export function formatAssignableAgents(storage: Pick<ChannelStorageAdapter, 'listAgents'>): string {
  const agents = storage.listAgents().filter((agent) => !agent.hidden)
  if (agents.length === 0) return 'No agents can take board tasks yet. The user can add one under Channels.'
  return agents.map((agent) => `- @${agent.name} — ${agent.provider}, ${agent.model}`).join('\n')
}

/** A refusal or failure the model should read and act on. */
function toolError(text: string): ToolResult {
  return { text, isError: true }
}

export type TaskBoardStorage = TaskStorageAdapter &
  ChannelStorageAdapter &
  ProjectStorageAdapter &
  NotificationStorageAdapter &
  Pick<ScopedChatStorageAdapter, 'getScopedChat'>

export class TaskBoardService {
  constructor(
    private readonly storage: TaskBoardStorage,
    private readonly projectId: number,
  ) {}

  private requireTask(number: number): Task {
    const task = this.storage.taskGetByNumber(this.projectId, number)
    if (!task) throw new Error(`Task #${number} not found in this project.`)
    return task
  }

  private agentName(agentId: number | null): string | null {
    return agentId != null ? (this.storage.getAgent(agentId)?.name ?? null) : null
  }

  /** One task as a line: number, status, title, assignee, labels. */
  formatRow(t: Task): string {
    const assignee = t.assignedAgentId ? ` -> @${this.agentName(t.assignedAgentId) ?? t.assignedAgentId}` : ''
    const labels = this.storage.taskGetLabels(t.id).map((l) => l.name)
    const labelStr = labels.length ? ` [${labels.join(', ')}]` : ''
    return `#${t.number} [${t.status}] ${t.title}${assignee}${labelStr}`
  }

  list(filter: { status?: TaskStatus; assignedAgentId?: number; labelId?: number; priority?: TaskPriority }): string {
    const tasks = this.storage.taskList({ projectId: this.projectId, ...filter })
    if (tasks.length === 0) return 'No tasks match.'
    return `## Tasks (${tasks.length})\n` + tasks.map((t) => this.formatRow(t)).join('\n')
  }

  async get(number: number, page: TaskPageRequest = {}): Promise<string> {
    const detail = this.storage.taskDetail(this.requireTask(number).id)
    if (!detail) throw new Error(`Task #${number} not found.`)
    const assignee = detail.assignedAgentId ? `@${this.agentName(detail.assignedAgentId)}` : 'unassigned'
    const labels = detail.labels.map((l) => l.name).join(', ') || '(none)'
    const lines = [
      `# Task #${detail.number}: ${detail.title}`,
      `status=${detail.status} priority=${detail.priority} assignee=${assignee} labels=${labels}`,
    ]
    if (detail.branchName) lines.push(`branch=${detail.branchName}`)
    lines.push('', '## Description', detail.description || '(none)')
    if (detail.attachments.length > 0) lines.push(imageNote(detail.attachments.length))
    // A spec: where it stands and where its files are. The files themselves are
    // on the change branch; a ticket's worktree was cut from it.
    const run = this.storage.specRunGet(detail.id)
    if (run) {
      lines.push(
        '',
        '## Spec',
        `stage=${run.stage}; files in \`${specDir(detail.number)}/\` on \`${detail.branchName ?? '?'}\` ` +
          `(${SPEC_FILES.brief}, ${SPEC_FILES.design}, ${SPEC_FILES.tickets}, ${SPEC_FILES.review})`,
      )
    } else if (detail.parentTaskId != null && this.storage.specRunGet(detail.parentTaskId)) {
      const parent = this.storage.taskGet(detail.parentTaskId)
      if (parent) {
        lines.push(
          '',
          '## Spec',
          `ticket of spec #${parent.number}; design in \`${specDir(parent.number)}/${SPEC_FILES.design}\``,
        )
      }
    }
    // An ordinary sub-task shares what its parent's description says. A spec's
    // tickets share design.md instead.
    const parentTask = detail.parentTaskId != null ? this.storage.taskGet(detail.parentTaskId) : null
    if (parentTask && parentTask.specStage == null) {
      lines.push('', `## Parent task #${parentTask.number}: ${parentTask.title}`, parentTask.description || '(none)')
      if (parentTask.attachments.length > 0) lines.push(imageNote(parentTask.attachments.length))
      const siblings = this.storage
        .taskListChildren(parentTask.id)
        .filter((t) => t.id !== detail.id && t.archivedAt == null)
      if (siblings.length > 0) lines.push('', '## Sibling tasks', ...siblings.map((t) => this.formatRow(t)))
    }
    const children = detail.specStage == null ? detail.children.filter((t) => t.archivedAt == null) : []
    if (children.length > 0) lines.push('', '## Sub-tasks', ...children.map((t) => this.formatRow(t)))
    const store = getChatStorage()?.coordinators
    for (const rules of store ? taskProjectRules(store, detail) : []) {
      lines.push('', `## Project rules (${rules.project})`, rules.text)
    }
    lines.push('', '## Activity')
    if (detail.activity.length === 0) {
      lines.push('(none)')
    } else {
      for (const activity of detail.activity) {
        const images = activity.kind === 'comment' ? activityAttachments(activity).length : 0
        lines.push(
          activity.kind === 'comment'
            ? `- ${activity.actorName}: ${activity.body}${images > 0 ? ` ${imageNote(images)}` : ''}`
            : `- ${activity.actorName} ${describeActivity(activity)}`,
        )
      }
    }
    return pageTaskText(lines.join('\n'), detail.number, page)
  }

  listAgents(): string {
    return formatAssignableAgents(this.storage)
  }

  /** Adds a todo task at the user's word — from a workspace chat or a channel. */
  createTask(
    input: { title: string; description?: string; priority?: TaskPriority; parent?: number; blockedBy?: number[] },
    agentId: number,
  ): ToolResult {
    const title = input.title.trim()
    if (!title) return toolError('The title is empty.')
    const parent = input.parent != null ? this.requireTask(input.parent) : null
    if (parent && (parent.parentTaskId != null || parent.specStage != null || parent.archivedAt != null)) {
      return toolError(`Task #${parent.number} cannot take sub-tasks: the parent has to be an open top-level task.`)
    }
    const blockers = (input.blockedBy ?? []).map((number) => this.requireTask(number).id)
    const task = this.storage.taskCreate({
      projectId: this.projectId,
      title,
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      ...(input.priority != null ? { priority: input.priority } : {}),
      ...(parent ? { parentTaskId: parent.id } : {}),
      ...(blockers.length ? { blockedBy: blockers } : {}),
      createdBy: 'agent',
      actorId: agentId,
      actorName: this.agentName(agentId) ?? 'agent',
    })
    broadcastTask(this.storage, task.id)
    return {
      text: `Created task #${task.number} "${task.title}" (todo).`,
      structured: { kind: 'created-task', taskId: task.id, taskNumber: task.number, title: task.title },
    }
  }

  dispatchTask(
    number: number,
    assignee: string,
    actorAgentId: number,
    workspaceMode?: TaskWorkspaceMode,
  ): string | ToolResult {
    const task = this.requireTask(number)
    const assigneeName = assignee.trim().replace(/^@/, '')
    if (!assigneeName) return toolError('Assignee is required.')
    const assigneeAgent = this.storage.getAgentByName(assigneeName)
    if (!assigneeAgent) return toolError(`Agent @${assigneeName} not found.`)
    const assigneeAgentId = assigneeAgent.id
    const project = projectOfTask(task)
    if (project && task.assignedAgentId !== assigneeAgentId) {
      return toolError(
        `Task #${number} belongs to the project "${project}", so a bot can't take it. The user dispatches it to an agent from the board or the project's chat.`,
      )
    }
    if (task.assignedAgentId != null && task.assignedAgentId !== assigneeAgentId) {
      return toolError(`Task #${number} is already assigned to @${this.agentName(task.assignedAgentId)}. Move on.`)
    }
    const advance = task.status === 'todo'
    if (workspaceMode && workspaceMode !== task.workspaceMode && task.executionChatId != null) {
      return toolError(`Task #${number} is already running in its workspace; it cannot move to a ${workspaceMode} one.`)
    }
    this.storage.taskUpdate(
      task.id,
      {
        assignedAgentId: assigneeAgentId,
        ...(advance ? { status: 'in_progress' as TaskStatus } : {}),
        ...(workspaceMode && task.specStage == null ? { workspaceMode } : {}),
      },
      { type: 'agent', id: actorAgentId, name: this.agentName(actorAgentId) ?? 'agent' },
    )
    broadcastTask(this.storage, task.id)
    // Moving into in_progress should actually start the assigned agent in its worktree.
    if (advance) {
      void maybeAutoDispatchTask(task.id).catch((err) =>
        console.error('[TaskBoard] auto-dispatch after dispatch failed:', err),
      )
    }
    return `Dispatched task #${number} to @${assigneeAgent.name}${advance ? ' -> in_progress' : ''}.`
  }

  async update(
    number: number,
    updates: { status?: TaskStatus; priority?: TaskPriority; title?: string; description?: string },
    agentId: number,
  ): Promise<string | ToolResult> {
    const task = this.requireTask(number)
    if (updates.status != null) {
      if (task.assignedAgentId !== agentId) {
        return toolError(`Only the assignee can change task #${number}'s status; dispatch it to this agent first.`)
      }
      if (!isValidTaskTransition(task.status, updates.status)) {
        return toolError(`Invalid transition for #${number}: ${task.status} -> ${updates.status}.`)
      }
      if (updates.status === 'done') {
        return toolError(
          `Human review required for #${number}: set it to in_review when ready; a human marks Done after review.`,
        )
      }
    }
    this.storage.taskUpdate(task.id, updates, {
      type: 'agent',
      id: agentId,
      name: this.agentName(agentId) ?? 'agent',
    })
    broadcastTask(this.storage, task.id)
    // Inbox: agent moved the task (e.g. → in_review "ready for your review").
    // A spec ticket in review waits on its reviewer agent, not on the user.
    if (updates.status != null && !(updates.status === 'in_review' && isReviewedTicket(this.storage, task.id))) {
      notifyTaskStatusChange(this.storage, task, updates.status, task.status)
    }
    if (updates.status === 'in_progress') {
      void maybeAutoDispatchTask(task.id).catch((err) =>
        console.error('[TaskBoard] auto-dispatch after update failed:', err),
      )
    } else if (updates.status === 'in_review') {
      void maybeAutoIntegrate(task.id, updates.status, {
        type: 'agent',
        id: agentId,
        name: this.agentName(agentId) ?? 'agent',
      }).catch((err) => console.error('[TaskBoard] auto-integrate after update failed:', err))
    }
    return `Updated task #${number}.`
  }

  proposeSubtasks(number: number, items: ProposedItemInput[], agentId: number): string | ToolResult {
    const task = this.requireTask(number)
    const agentName = this.agentName(agentId) ?? 'agent'
    try {
      const { unknownAssignees } = proposeSubtasks(this.storage, task, agentId, agentName, items)
      const unknown =
        unknownAssignees.length > 0
          ? ` No agent is named ${unknownAssignees.map((n) => `@${n}`).join(', ')}; the user will pick one.`
          : ''
      return (
        `Proposed ${items.length} sub-task${items.length > 1 ? 's' : ''} on #${number}.${unknown} ` +
        'The user picks the agent and workspace for each and confirms on the board. End your turn now; ' +
        'you will get a message when they are dispatched.'
      )
    } catch (err) {
      if (err instanceof SubtaskProposalError) return toolError(err.message)
      throw err
    }
  }

  comment(number: number, body: string, agentId: number): string {
    const task = this.requireTask(number)
    const agentName = this.agentName(agentId) ?? 'agent'
    this.storage.taskAppendActivity(task.id, {
      kind: 'comment',
      actorType: 'agent',
      actorId: agentId,
      actorName: agentName,
      body,
    })
    broadcastTask(this.storage, task.id)
    // Progress notes are visible on the Linear issue too (design.md §9).
    mirrorAgentComment(task.id, agentName, body)
    return `Posted to task #${number}.`
  }

  /**
   * Push the task branch and open (or update) its pull request. Only the
   * task's own execution agent may ship it; the worktree carries no
   * credentials, so this is the one way code leaves the machine.
   */
  async submitPullRequest(
    number: number,
    input: { title: string; body: string; branch: string },
    agentId: number,
  ): Promise<ToolResult> {
    const task = this.requireTask(number)
    if (task.assignedAgentId !== agentId) {
      return toolError(`Only the agent assigned to task #${number} can submit its pull request.`)
    }
    const res = await submitPullRequest(this.storage, task, input)
    return res.isError ? toolError(res.text) : { text: res.text }
  }
}

function describeActivity(activity: TaskActivity): string {
  const meta = activity.meta ?? {}
  switch (activity.kind) {
    case 'status':
      return `changed status ${String(meta.from ?? '')} -> ${String(meta.to ?? '')}`
    case 'assign':
      return meta.to ? 'assigned the task' : 'unassigned the task'
    case 'dispatch':
      return 'dispatched the task'
    case 'branch':
      return `created branch ${String(meta.branch ?? '')}`
    default:
      return activity.body || 'updated the task'
  }
}
