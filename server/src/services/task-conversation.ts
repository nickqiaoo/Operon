// A Board card dispatched to a conversation of its own.
//
//   dispatch  →  a conversation is started for the card, and the card points at it (tasks.execution_chat_id)
//   turn runs →  in progress; blocked on the person → needs input (task-needs-input.ts)
//   turn ends →  in review, with the reply posted on the card; a failure → needs input, with the reason
//
// The conversation is an ordinary one in the card's workspace, or, for a card on
// a Project, a thread of that Project. The card does not care which: everything
// here goes by the pointer. The program moves the card, not the model, so it
// works for any agent and needs no board tools in the conversation.
//
// A card run by a Bot is the other path (`dispatchProjectTask`): its session is
// a scoped chat, and the Bot moves its own card.

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isToolUIPart, type FileUIPart, type UIMessage } from 'ai'
import { isSupersededPart } from '../../../shared/superseded-part.js'
import { threadMessageOf } from '../../../shared/thread-message.js'
import { AgentInbox } from '../storage/agent-inbox.js'
import { CoordinatorError, type CoordinatorStore } from '../storage/coordinators.js'
import { mirrorAgentComment } from '../gateway/surfaces/surface-sync.js'
import type { NotificationStorageAdapter, TaskStorageAdapter } from '../storage/interface.js'
import type { Workspace } from '../types/project.js'
import type { Task, TaskActor, TaskStatus, TaskWorkspaceMode } from '../types/task.js'
import { runChatTurn } from './ai/chat-flow.js'
import {
  isChatTurnBusy,
  onChatTurnFinished,
  onChatTurnStarted,
  type ChatTurnFinished,
} from './ai/chat-turn-lifecycle.js'
import { getProviders } from './ai/providers.js'
import { getChatStorage } from './ai/state.js'
import {
  assertTaskReady,
  checkoutTaskWorktree,
  resolveSharedWorkspace,
  scheduleTask,
} from './channel/agent-orchestrator.js'
import { isChatBeingViewed } from './chat-viewers.js'
import { resolveAgentConfig } from './external-agent.js'
import { getDefaultBaseBranch, getDefaultLocalBranch, getHeadSha, localBranchExists } from './git.js'
import { selfNodeId } from './local-identity.js'
import { notifyTaskStatusChange } from './notification-service.js'
import { changeBranchName } from './spec/change-branch.js'
import { activityAttachments, taskAttachmentFiles } from './task-attachments.js'
import { silentPeerTurn } from './coordinator/thread-peers.js'
import { broadcastTask } from './task-events.js'
import { waitForTaskTitle } from './task-title.js'
import { workspaceChatAgentContext } from './workspace-assistant.js'
import { worktreePathFor } from './worktree-paths.js'

type Storage = CoordinatorStore['storage']

/** Status changes made here, as opposed to by a person, a Bot or a waiting question. */
const ACTOR: TaskActor = { type: 'system', name: 'Conversation' }

/** A turn's reply as posted on the card; the whole of it stays in the conversation. */
const MAX_REPLY_CHARS = 20_000

const isClosed = (task: Task) => task.archivedAt != null || task.status === 'done' || task.status === 'cancelled'

const providerName = (providerId: string | undefined) =>
  getProviders().find((p) => p.id === providerId)?.label ?? providerId ?? 'Agent'

export interface ConversationDispatch {
  providerId: string
  model: string
  effort?: string
  /** The permission mode. Left out, the agent's auto-approval tier. */
  modeId?: string
  workspaceMode?: TaskWorkspaceMode
  /** `shared` only: which workspace of the card's repository. */
  workspaceId?: number
  /** Puts a card that is on no Project on this one, so it is done by a thread of it. */
  logicalProjectId?: string
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** What has to hold for a card to be given a new conversation, checked again right before it is. */
export function assertConversationDispatch(storage: Storage, taskId: number): Task {
  const task = storage.taskGet(taskId)
  if (!task) throw new CoordinatorError('task_not_found', 404, 'Task not found')
  if (task.archivedAt != null || task.status === 'cancelled') {
    throw new CoordinatorError(
      'task_closed',
      409,
      `Task #${task.number} is ${task.archivedAt != null ? 'archived' : 'cancelled'}. Restore it first.`,
    )
  }
  const parent = task.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  if (task.specStage != null || parent?.specStage != null) {
    throw new CoordinatorError(
      'spec_task',
      409,
      'This card is a record of the retired Spec workflow. Create a new card to carry on with the work.',
    )
  }
  assertTaskReady(storage, task)
  if (task.executionChatId != null && isChatTurnBusy(task.executionChatId)) {
    throw new CoordinatorError(
      'task_running',
      409,
      `Task #${task.number} is still being worked on. Stop that conversation first.`,
    )
  }
  return task
}

/**
 * Where the card's conversation runs. A card in a worktree of its own keeps that
 * worktree when it is dispatched again: Done merges the card's one branch, so the
 * next conversation carries on from what the last one left.
 * `base` is set only when the worktree was made now.
 */
export async function taskWorkspace(
  storage: Storage,
  task: Task,
  mode: TaskWorkspaceMode,
  options: { workspaceId?: number; originChatId?: number } = {},
): Promise<{ workspace: Workspace; base?: string }> {
  if (mode === 'shared') return { workspace: resolveSharedWorkspace(storage, task, options.workspaceId) }
  const own = task.workspaceMode === 'new' && task.workspaceId != null ? storage.getWorkspace(task.workspaceId) : null
  if (own && existsSync(own.worktreePath)) return { workspace: own }
  const project = storage.getProject(task.projectId)
  if (!project) throw new CoordinatorError('repository_not_found', 404)
  const branchName = changeBranchName(task.number)
  const worktreePath = worktreePathFor(project.id, project.rootPath, `task-${task.number}`)
  const reused = existsSync(worktreePath)
  // Done merges into the local default branch, so the work starts from it.
  const local = await getDefaultLocalBranch(project.rootPath)
  const baseBranch =
    (local && (await localBranchExists(project.rootPath, local))
      ? local
      : await getDefaultBaseBranch(project.rootPath)) ?? undefined
  const workspace = await checkoutTaskWorktree(storage, project, {
    branchName,
    worktreePath,
    baseBranch,
    workspaceName: `#${task.number} ${task.title}`,
    originChatId: options.originChatId,
  })
  return { workspace, base: reused ? undefined : ((await getHeadSha(worktreePath)) ?? undefined) }
}

/** The workspace a dispatch names: the one to share, or any of the repository's to branch from. */
export function taskPlace(storage: Storage, task: Task, mode: TaskWorkspaceMode, workspaceId?: number): Workspace {
  const place =
    mode === 'shared' ? resolveSharedWorkspace(storage, task, workspaceId) : storage.listWorkspaces(task.projectId)[0]
  if (!place)
    throw new CoordinatorError('workspace_unavailable', 422, 'Open this repository once before dispatching its tasks')
  return place
}

/** Point the card at the conversation just made for it. Call inside the transaction that made it. */
export function bindTaskConversation(
  storage: Storage,
  task: Task,
  input: {
    chatId: number
    workspace: Workspace
    mode: TaskWorkspaceMode
    providerId: string
    model?: string
    effort?: string
  },
): void {
  const { chatId, workspace, mode, providerId, model, effort } = input
  const latest = storage.taskGet(task.id)
  if (!latest || latest.executionChatId !== task.executionChatId || latest.assignedAgentId !== task.assignedAgentId) {
    throw new CoordinatorError('task_changed', 409, 'The task changed while its workspace was being prepared')
  }
  const shared = mode === 'shared'
  storage.taskUpdate(
    task.id,
    {
      status: 'in_progress',
      assignedAgentId: null,
      executionChatId: chatId,
      // A shared workspace's branch is not this task's: Done has nothing of its own to merge.
      branchName: shared ? null : workspace.branchName,
      workspaceId: workspace.id,
      workspaceMode: mode,
    },
    ACTOR,
  )
  const runner = [providerName(providerId), model].filter(Boolean).join(' · ')
  storage.taskAppendActivity(task.id, {
    kind: 'dispatch',
    actorType: 'system',
    actorName: 'system',
    body: shared ? `Dispatched to ${runner} in shared workspace ${workspace.name}` : `Dispatched to ${runner}`,
    meta: {
      chatId,
      providerId,
      model,
      effort,
      ...(shared
        ? { workspaceMode: 'shared', workspaceId: workspace.id, workspaceName: workspace.name }
        : { branch: workspace.branchName }),
    },
  })
}

export const taskConversationTitle = (task: Pick<Task, 'number' | 'title'>) => `#${task.number} ${task.title}`

/**
 * The first message of the card's conversation. It carries the card in full,
 * so it can start without reading the board. `thread` is set when it runs as a
 * thread of a Project, which can ask the threads on the sibling cards.
 */
export function taskConversationPrompt(
  storage: TaskStorageAdapter,
  task: Task,
  run: { workspace: Workspace; mode: TaskWorkspaceMode; note?: string; thread?: boolean },
): string {
  const { workspace, mode, note, thread } = run
  const parent = task.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  const siblings = parent
    ? storage.taskListChildren(parent.id).filter((t) => t.id !== task.id && t.archivedAt == null)
    : []
  const comments = storage.taskListActivity(task.id).filter((a) => a.kind === 'comment' && a.body.trim())
  return [
    `# Task #${task.number}: ${task.title}`,
    task.description.trim() || (note?.trim() ? '' : '(no description)'),
    note?.trim(),
    parent && `## Parent task #${parent.number}: ${parent.title}\n${parent.description.trim() || '(no description)'}`,
    parent &&
      'What the parent task says applies to your work too. If it conflicts with your own task, stop and ask.' +
        (siblings.length
          ? ` Others work on the sibling tasks, so leave these alone: ${siblings.map((t) => `#${t.number} ${t.title}`).join('; ')}.` +
            (thread
              ? ' If you have a question about one of them, find the thread working on it with project_task_list and ask it with project_thread_send.'
              : '')
          : ''),
    comments.length > 0 &&
      `## Comments on this task\n${comments.map((a) => `- ${a.actorName}: ${a.body.trim()}`).join('\n')}`,
    '## Working on it',
    mode === 'shared'
      ? `You are in the shared workspace "${workspace.name}", currently on \`${workspace.branchName}\`. The user and other agents may be ` +
        'editing here too. Change only what this task needs, never reset, stash, check out or discard changes you did not make, ' +
        'and do not commit unless the task asks you to.'
      : `You are on branch \`${workspace.branchName}\` in a worktree of this task's own. The branch is merged when the user marks the task done, so do not merge it yourself.`,
    'The board follows this conversation: it moves the task as you work and posts the last message of each of your turns on it. ' +
      'End with what you did, how you checked it and what is left. If you need a decision from the user, ask with your question tool.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Images on the card, its parent and its comments: the prompt has their text only. */
export function taskConversationFiles(storage: TaskStorageAdapter, task: Task): FileUIPart[] {
  const parent = task.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  return taskAttachmentFiles(
    [
      ...task.attachments,
      ...(parent?.attachments ?? []),
      ...storage
        .taskListActivity(task.id)
        .filter((a) => a.kind === 'comment')
        .flatMap(activityAttachments),
    ].slice(0, 20),
  )
}

/**
 * Start a new conversation on a card. A card on a Project (its own link, or its
 * parent's) becomes a thread of that Project, which its main chat hears from.
 * Any other card gets an ordinary conversation in its workspace.
 */
export async function dispatchTaskConversation(taskId: number, input: ConversationDispatch): Promise<void> {
  const store = getChatStorage()?.coordinators
  if (!store) throw new Error('Conversation storage unavailable')
  const { storage } = store
  // A title left blank is being generated, and it names the conversation.
  await waitForTaskTitle(taskId)
  const task = assertConversationDispatch(storage, taskId)
  const mode = input.workspaceMode ?? task.workspaceMode
  const nodeId = selfNodeId()
  const project = store.projectOfTask(nodeId, task)
  if (input.logicalProjectId && !project)
    return dispatchOntoProject(store, task, { ...input, logicalProjectId: input.logicalProjectId })
  if (input.logicalProjectId && project?.logicalProjectId !== input.logicalProjectId) {
    throw new CoordinatorError('task_on_project', 409, `Task #${task.number} is already on ${project?.name}`)
  }
  if (project) {
    const { CoordinatorService } = await import('./coordinator/service.js')
    const place = taskPlace(storage, task, mode, input.workspaceId)
    const receipt = await new CoordinatorService(store, nodeId).dispatch(
      store.get(nodeId, project.logicalProjectId).coordinatorRef.chatId,
      {
        operationId: randomUUID(),
        prompt: '',
        taskId: task.id,
        worktree: mode,
        place: { kind: 'workspace', nodeId, workspaceId: place.id },
        assignee: {
          kind: 'provider',
          providerId: input.providerId,
          model: input.model,
          effort: input.effort,
          modeId: input.modeId,
        },
      },
      taskConversationTitle(task),
    )
    // Once a conversation exists the card shows how it went, a failed start included.
    if (receipt.state === 'failed' && !receipt.chat) throw new CoordinatorError(receipt.code, 422)
    return
  }

  if (!getProviders().some((p) => p.id === input.providerId && p.available)) {
    throw new CoordinatorError(
      'provider_unavailable',
      422,
      `${providerName(input.providerId)} is not available on this machine`,
    )
  }
  const { modelId, effort, modeId } = await resolveAgentConfig(input, true)
  const { workspace } = await taskWorkspace(storage, task, mode, { workspaceId: input.workspaceId })
  const { chatId, key } = store.write(() => {
    const current = assertConversationDispatch(storage, taskId)
    const notification = taskConversationPrompt(storage, current, { workspace, mode })
    const files = taskConversationFiles(storage, current)
    const chatId = storage.createChat({
      tp: 'chat',
      title: taskConversationTitle(current),
      workspaceId: workspace.id,
      providerId: input.providerId,
      model: modelId,
      thinkingLevel: effort,
      updatedAt: Date.now(),
      metadata: { modeId },
    })
    bindTaskConversation(storage, task, {
      chatId,
      workspace,
      mode,
      providerId: input.providerId,
      model: modelId,
      effort,
    })
    const key = 'task/dispatch/' + randomUUID()
    new AgentInbox(store.db).enqueue('task', chatId, key, { notification, files })
    return { chatId, key }
  })
  broadcastTask(storage, taskId)
  if (!(await scheduleTask(store, chatId, key))) {
    settleTurn(storage, { chatId, turnId: key, status: 'failed', error: 'The conversation could not be started.' })
  }
}

/** Put the card on a Project and dispatch it there. One that got no conversation goes back to being on none. */
async function dispatchOntoProject(
  store: CoordinatorStore,
  task: Task,
  input: ConversationDispatch & { logicalProjectId: string },
): Promise<void> {
  const { logicalProjectId } = input
  const { storage } = store
  const nodeId = selfNodeId()
  const { linkId } = store.write(() =>
    store.link(nodeId, logicalProjectId, { kind: 'task', nodeId, id: task.id }, randomUUID()),
  )
  try {
    await dispatchTaskConversation(task.id, input)
  } catch (error) {
    if (storage.taskGet(task.id)?.executionChatId === task.executionChatId)
      store.write(() => store.unlink(nodeId, logicalProjectId, linkId))
    throw error
  } finally {
    store.publish({ type: 'links-changed', logicalProjectId })
  }
}

/**
 * Start a turn in a card's ordinary conversation, the way the chat tab would:
 * with the same agent context, so the person's next message reuses the session
 * instead of rebuilding it.
 */
export async function startTaskConversationTurn(
  storage: Storage,
  chatId: number,
  message: UIMessage,
  beforeSend: () => void,
): Promise<void> {
  const meta = storage.getChatMeta(chatId)
  if (!meta) throw new Error('Conversation not found')
  await runChatTurn(
    {
      chatId,
      requestId: message.id,
      messages: [message],
      providerId: meta.providerId,
      modelId: meta.model,
      modeId: meta.metadata?.modeId,
      thinkingLevel: meta.thinkingLevel,
      workspaceId: meta.workspaceId,
      serviceTier: meta.metadata?.chatRuntimeOptions?.serviceTier === 'fast' ? 'fast' : undefined,
      agentContext: workspaceChatAgentContext(storage, {
        chatId,
        workspaceId: meta.workspaceId,
        providerId: meta.providerId,
        modelId: meta.model,
      }),
    },
    { userFacing: true, notifyInbox: true, admission: 'idle-only', beforeSend },
  )
}

// ---------------------------------------------------------------------------
// The card follows the conversation
// ---------------------------------------------------------------------------

/** What the agent said last: the text after its final tool call, not the narration between calls. */
export function lastReply(message: UIMessage | undefined): string {
  let reply: string[] = []
  let open = false
  for (const part of message?.parts ?? []) {
    if (isToolUIPart(part)) open = false
    if (part.type !== 'text' || isSupersededPart(part) || !part.text.trim()) continue
    if (!open) reply = []
    open = true
    reply.push(part.text.trim())
  }
  const text = reply.join('\n\n')
  return text.length > MAX_REPLY_CHARS ? `${text.slice(0, MAX_REPLY_CHARS)}…` : text
}

function moveTask(
  storage: Storage & NotificationStorageAdapter,
  task: Task,
  status: 'in_progress' | 'in_review' | 'needs_input',
  notify: boolean,
) {
  if (task.status === status) return
  storage.taskUpdate(task.id, { status }, ACTOR)
  // Said to nobody who is looking at the conversation: they just saw it happen.
  if (notify && !(task.executionChatId != null && isChatBeingViewed(task.executionChatId))) {
    notifyTaskStatusChange(storage, task, status, task.status)
  }
}

function settleTurn(storage: Storage, event: ChatTurnFinished, before?: TaskStatus): void {
  const task = storage.taskGetByConversation(event.chatId)
  if (!task) return
  // It answered another thread and did nothing on the card: that stands where it stood.
  if (silentPeerTurn(event) && !isClosed(task) && !isChatTurnBusy(event.chatId)) {
    if (before && before !== task.status) storage.taskUpdate(task.id, { status: before }, ACTOR)
    return broadcastTask(storage, task.id)
  }
  // Talking on after Done, or on an archived card, does not reopen it.
  if (isClosed(task)) return broadcastTask(storage, task.id)
  // A newer turn is already at it: that one says where the card stands.
  const busy = isChatTurnBusy(event.chatId)
  const post = (actorType: 'agent' | 'system', body: string, extra: Record<string, unknown> = {}) =>
    storage.taskAppendActivity(task.id, {
      kind: 'comment',
      actorType,
      body,
      meta: { chatId: event.chatId, turnId: event.turnId, ...extra },
      actorName: actorType === 'agent' ? providerName(storage.getChatMeta(event.chatId)?.providerId) : 'system',
    })
  if (event.status === 'completed') {
    const reply = lastReply(event.message)
    if (reply) {
      const { actorName } = post('agent', reply)
      mirrorAgentComment(task.id, actorName, reply)
    }
    if (!busy) moveTask(storage, task, 'in_review', true)
  } else if (!busy) {
    // Stopped or failed, nobody is working on it until the person says something.
    if (event.status === 'failed')
      post('system', event.error?.trim() || 'The conversation ended with an error.', { event: 'conversation.failed' })
    moveTask(storage, task, 'needs_input', event.status === 'failed')
  }
  broadcastTask(storage, task.id)
}

/**
 * A card says in progress, but its turn died with the process. Skipped while a
 * message is still queued for the conversation: that one is about to be sent.
 */
function sweepInterrupted(storage: Storage, store: CoordinatorStore): void {
  const queued = store.db.prepare(
    "SELECT 1 FROM agent_inbox WHERE recipient_chat_id=? AND state IN ('pending','claimed') LIMIT 1",
  )
  for (const task of storage.taskList({ status: 'in_progress' })) {
    const chatId = task.executionChatId
    if (chatId == null || isChatTurnBusy(chatId) || !storage.taskGetByConversation(chatId) || queued.get(chatId))
      continue
    // Put there by hand, it is in progress because the person says so.
    if (
      storage
        .taskListActivity(task.id)
        .filter((a) => a.kind === 'status')
        .at(-1)?.actorType !== 'system'
    )
      continue
    storage.taskAppendActivity(task.id, {
      kind: 'comment',
      actorType: 'system',
      actorName: 'system',
      body: 'Operon restarted while this was being worked on. Reply to carry on.',
      meta: { chatId, event: 'conversation.interrupted' },
    })
    storage.taskUpdate(task.id, { status: 'needs_input' }, ACTOR)
    broadcastTask(storage, task.id)
  }
}

let stop: (() => void) | null = null

/** Call once message recovery has queued what it will resend. */
export function initTaskConversations(store: CoordinatorStore): () => void {
  stop?.()
  const { storage } = store
  sweepInterrupted(storage, store)
  /** Where the card stood when another thread's message started a turn, by turn. */
  const before = new Map<string, TaskStatus>()
  const stopStarted = onChatTurnStarted(({ chatId, requestId, messages }) => {
    const task = chatId ? storage.taskGetByConversation(chatId) : null
    if (!task) return
    if (requestId && threadMessageOf(messages?.at(-1))) before.set(requestId, task.status)
    if (!isClosed(task)) moveTask(storage, task, 'in_progress', false)
    broadcastTask(storage, task.id)
  })
  const stopFinished = onChatTurnFinished((event) => {
    settleTurn(storage, event, before.get(event.turnId))
    before.delete(event.turnId)
  })
  stop = () => {
    stopStarted()
    stopFinished()
    stop = null
  }
  return stop
}
