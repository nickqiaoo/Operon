import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import type { FileUIPart, UIMessage } from 'ai'
import type {
  ChatStorageAdapter,
  ScopedChatStorageAdapter,
  ChannelStorageAdapter,
  NotificationStorageAdapter,
  ProjectStorageAdapter,
  TaskStorageAdapter,
} from '../../storage/interface.js'
import type { ChannelMessage } from '../../types/channel.js'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type { AgentMcpContext } from '../ai/types.js'
import type { Workspace } from '../../types/project.js'
import { emitProjectEvent, publishChannelMessage } from '../channel-bus.js'
import { abortChat, runChatTurn, type ChatTurn } from '../ai.js'
import { resetScopedChat } from './scoped-chat-reset.js'
import {
  commit,
  getDefaultLocalBranch,
  getCurrentBranch,
  getStatus,
  mergeBranch,
  worktreeAdd,
  worktreeRemove,
  excludeLocally,
  MergeConflictError,
  worktreeList,
  worktreePrune,
  localBranchExists,
} from '../git.js'
import { worktreePathFor, sanitizeSegment } from '../worktree-paths.js'
import { broadcastTask } from '../task-events.js'
import { notifyTaskTurnFinished, setTaskSessionResolver, type TaskSessionRef } from '../notification-service.js'
import { SPEC_FILES, restoreSpecFiles, specDir, withSpecFilesArchived, type SpecLocation } from '../spec/files.js'
import { specDesignChanged } from '../spec/spec-service.js'
import { startIntegration, unreviewedFiles } from '../spec/review-run.js'
import { stopDesignRun } from '../spec/design-run.js'
import { RewindService } from '../rewind/index.js'
import {
  isReviewedTicket,
  onTicketInReview,
  onTicketLanded,
  onTicketSentBack,
  onTicketTurnEnded,
  recordTicketChat,
} from '../spec/build-run.js'
import { SURFACE_PROMPT, observeTaskChatPart, taskHasSurfaces } from '../../gateway/surfaces/task-surface-bridge.js'
import type { RuntimeStreamPart, RuntimeTextStreamPart } from '@operon/agent-runtime'
import { changeBranchName, mergeChildIntoParent, type ChangeActor } from '../spec/change-branch.js'
import type { Task, TaskStatus, TaskWorkspaceMode } from '../../types/task.js'
import { AgentInbox } from '../../storage/agent-inbox.js'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import { activityAttachments, taskAttachmentFiles } from '../task-attachments.js'
import { waitForTaskTitle } from '../task-title.js'
import { isChatTurnBusy, waitForChatTurnIdle } from '../ai/chat-turn-lifecycle.js'
import {
  deliverScopedChat,
  handleScopedChatFinish as driverHandleFinish,
  registerChatAdapter,
  initChatFinishDispatch,
  MAX_IDLE_RETRIES,
  type ChatPlatformAdapter,
} from '../scoped-chat-driver.js'
import {
  buildAgentSystemPrompt,
  buildPeerFollowUpPrompt,
  buildRecoveryPrompt,
  buildThreadSessionPrompt,
  buildThreadStartPrompt,
  buildWakeUpPrompt,
  type WakeMessages,
} from './agent-system-prompt.js'
import { formatChannelMessage } from '../agent-comm/channel-message-format.js'
import { canWake, markReadIn, streamOfChat, streamTarget, unreadIn, type SessionStream } from './session-stream.js'
import { emitThreadUpdated, onSessionInputChanged, registerThreadDelivery, routeThreadMessage } from './threads.js'
import { initChannelAttention } from './channel-attention.js'
import { getChatStorage } from '../ai/state.js'
import { selfNodeId } from '../local-identity.js'
import { taskProjectRules } from '../coordinator/task-rules.js'
import { subscribePendingInput } from '../ai/chat-pending-input.js'
import { resolveAgentEnv } from './agent-env.js'
import { channelAttachmentFiles, MAX_MESSAGE_IMAGES } from './channel-attachments.js'
import { assistantAgentMode } from '../agents/subagent-mode.js'
import {
  cancelPeerNudge,
  describeSenders,
  getFollowUps,
  MAX_AGENT_FOLLOW_UPS,
  planRewake,
  selectWakeMessages,
  setFollowUps,
} from './peer-awareness.js'

type Storage = ChannelStorageAdapter &
  ProjectStorageAdapter &
  ScopedChatStorageAdapter &
  TaskStorageAdapter &
  NotificationStorageAdapter

/** Context usage threshold (0-1) above which auto-compact is triggered for providers that don't auto-compact */
const AUTO_COMPACT_THRESHOLD = 0.8
/** Providers that handle compaction internally and don't need orchestrator-triggered compact */
const SELF_COMPACTING_PROVIDERS = new Set(['opencode'])

let _storage: Storage | null = null
let _stopWatchingTasks: (() => void) | null = null
let _stopWatchingPendingInput: (() => void) | null = null
/**
 * When each task binding's current turn started, for the turn-end notice. Only
 * turns the orchestrator starts are here: a message the user types into the
 * task's tab is their own conversation, announced (if at all) as a chat.
 */
const taskTurnStartedAt = new Map<number, number>()

// ---- Public helpers ----

/** App and task agents are owned by orchestration, not by the tabs viewing them. */
export function isAgentOwnedChat(chatId: number): boolean {
  if (!_storage) return false
  const binding = _storage.getChatScope(chatId)
  return (
    binding != null && (binding.scopeKind === 'app' || binding.scopeKind === 'task' || binding.scopeKind === 'thread')
  )
}

// ---- Public init ----

export function initOrchestrator(storage: Storage): void {
  _storage = storage
  _stopWatchingTasks?.()
  _stopWatchingTasks = storage.onTaskChange(onTaskChanged)
  // Repair existing Specs too; these agents are hidden from ordinary pickers.
  for (const binding of storage.listScopedChats({ scopeKind: 'task' })) {
    const task = storage.taskGet(Number(binding.scopeKey))
    if (task?.specStage != null && task.executionChatId === binding.id) attachSpecCoordinator(task.id, binding.agentId)
  }
  registerChatAdapter(channelAdapter)
  registerChatAdapter(threadAdapter)
  registerChatAdapter(taskFinishAdapter)
  initChatFinishDispatch(storage)
  setTaskSessionResolver((taskId) => taskSessionOf(storage, taskId))
  // An approval or question a channel / thread session raises shows in the channel.
  _stopWatchingPendingInput?.()
  _stopWatchingPendingInput = subscribePendingInput((change) => onSessionInputChanged(storage, change.chatId))
  initChannelAttention(storage)
  registerThreadDelivery({
    toThreadSession: (binding) =>
      deliverScopedChat(storage, threadAdapter, storage.getScopedChat(binding.id) ?? binding),
    toChannelSessions: (channelId, message) => deliverToChannelSessions(channelId, message),
    toChannelSession: (binding) =>
      deliverScopedChat(storage, channelAdapter, storage.getScopedChat(binding.id) ?? binding),
  })
}

// ---- Core routing ----

/**
 * Route a newly created channel message to the sessions it is for. Called
 * after every human message is persisted (agents' own posts are routed by the
 * workspace chat tools). The persisted inbox decides which channel
 * or thread sessions receive a wake for this message.
 * Fire-and-forget from the route handler.
 */
export async function routeMessageToAgents(channelId: number, message: ChannelMessage): Promise<void> {
  const storage = _storage
  if (!storage) {
    console.warn('[Orchestrator] routeMessageToAgents: storage not initialised')
    return
  }
  if (message.threadRootId != null) {
    const channel = storage.getChannel(channelId)
    if (!channel) return
    await routeThreadMessage(storage, channel, message)
    return
  }
  await deliverToChannelSessions(channelId, message)
}

/** Notify channel sessions with a wake entry for this message. */
async function deliverToChannelSessions(channelId: number, message: ChannelMessage): Promise<void> {
  const storage = _storage
  if (!storage) return

  const channel = storage.getChannel(channelId)
  if (!channel) {
    console.warn(`[Orchestrator] routeMessageToAgents: channel ${channelId} not found`)
    return
  }

  const sessions = storage.listChatsInScope('app', String(channelId))
  console.log(
    `[Orchestrator] routeMessageToAgents: channel=#${channel.name} msgId=${message.id} ` +
      `sender=${message.senderName} members=[${sessions.map((m) => m.agentId).join(',')}]`,
  )

  for (const binding of sessions) {
    const { agentId } = binding
    // An earlier delivery can yield while another turn reads this message.
    if (!storage.hasWakeMessage(binding.id, message.id)) continue
    // A human spoke: agent-only follow-ups start counting again from zero.
    if (message.senderType === 'human') setFollowUps(storage, binding.id, 0)

    try {
      await deliverScopedChat(storage, channelAdapter, binding)
    } catch (err) {
      console.error(`[Orchestrator] routeMessageToAgents error for agent ${agentId}:`, err)
    }
  }
}

/**
 * Check a task's branch out in its worktree, and return the workspace row for it.
 * Both survive an earlier dispatch: a worktree already there is used as it is, a
 * branch without one is checked out again, and a row is never doubled.
 */
export async function checkoutTaskWorktree(
  storage: Pick<ProjectStorageAdapter, 'listWorkspaces' | 'createWorkspace'>,
  project: { id: number; rootPath: string },
  options: {
    branchName: string
    worktreePath: string
    baseBranch?: string
    workspaceName: string
    originChatId?: number
  },
): Promise<Workspace> {
  const { branchName, worktreePath, baseBranch, workspaceName, originChatId } = options
  const repoPath = project.rootPath
  // git worktree add won't create missing parent dirs.
  await fs.mkdir(path.dirname(worktreePath), { recursive: true })
  const alreadyRegistered =
    existsSync(worktreePath) &&
    (await worktreeList(repoPath)).some((w) => path.resolve(w.path) === path.resolve(worktreePath))
  if (!alreadyRegistered) {
    try {
      await worktreeAdd(repoPath, worktreePath, branchName, true, baseBranch)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('already exists')) {
        // Branch exists but has no worktree yet — check it out without -b.
        await worktreeAdd(repoPath, worktreePath, branchName, false)
      } else if (!msg.includes('already checked out')) {
        throw err
      }
    }
  }
  return (
    storage.listWorkspaces(project.id).find((w) => w.worktreePath === worktreePath) ??
    storage.createWorkspace(project.id, {
      name: workspaceName,
      branchName,
      worktreePath,
      ...(originChatId != null ? { originChatId } : {}),
    })
  )
}

// Only dispatched tasks that need a checkout enter this path.
async function provisionTaskWorkspace(
  agentId: number,
  projectId: number,
  options: {
    suffix?: string
    workspaceName: string
    branchName?: string
    baseBranch?: string
    worktreeName?: string
  },
) {
  const storage = _storage
  if (!storage) throw new Error('Orchestrator not initialised')

  const agent = storage.getAgent(agentId)
  const project = storage.getProject(projectId)
  if (!agent || !project) throw new Error(`Agent ${agentId} or project ${projectId} not found`)

  // Collision-proof identity: agent and work-context live in SEPARATE path
  // segments (real '/'), and the agent segment is prefixed with the globally
  // unique agent id. So distinct agents never collide (distinct id prefix), and
  // a sanitized name can't bleed into the context segment (no '/' survives
  // sanitize) — e.g. an agent literally named "claude-task-3" can't clash with
  // agent "claude"'s task #3.
  const repoPath = project.rootPath
  const agentSeg = `${agentId}-${sanitizeSegment(agent.name)}`
  const context = options.suffix ? sanitizeSegment(options.suffix) : 'main'
  const branchName = options.branchName ?? `operon/${agentSeg}/${context}`
  const worktreeRel = options.worktreeName ?? path.join(agentSeg, context)
  const worktreePath = worktreePathFor(projectId, repoPath, worktreeRel)

  const workspace = await checkoutTaskWorktree(storage, project, {
    branchName,
    worktreePath,
    baseBranch: options.baseBranch,
    workspaceName: options.workspaceName,
  })

  const memoryDir = path.join(worktreePath, '.agent-memory')
  await fs.mkdir(memoryDir, { recursive: true })
  await fs.mkdir(path.join(memoryDir, 'notes'), { recursive: true })

  const memoryMd = `# ${agent.name}\n\n## Role\n${agent.instructions || 'No role defined yet.'}\n\n## Key Knowledge\n- No notes yet.\n\n## Active Context\n- First startup.\n`
  const memoryPath = path.join(memoryDir, 'MEMORY.md')
  try {
    await fs.access(memoryPath)
  } catch {
    await fs.writeFile(memoryPath, memoryMd, 'utf-8')
  }

  // Not the tracked .gitignore: editing it left every fresh worktree dirty, and
  // agents committed that line into their task's branch.
  await excludeLocally(worktreePath, '.agent-memory/')

  console.log(
    `[Orchestrator] provisionTaskWorkspace: agent=${agentId} project=${projectId} ` +
      `workspace=${workspace.id} path=${worktreePath}`,
  )
  return workspace
}

// ---- Chat start ----

/**
 * The permission mode a binding's session runs in. The agent's own setting
 * wins. Without one, a channel or thread session — which nobody is watching
 * turn by turn — runs in its provider's auto-approval tier: it goes ahead with
 * what looks safe and asks only about the rest, and that question shows up as
 * a card in the channel or thread. The provider's own default asks about nearly
 * everything, which left these sessions stuck. Task sessions keep the default.
 */
function scopedModeId(agent: { provider: string; permissionMode: string }, binding: ScopedChat): string | undefined {
  if (agent.permissionMode) return agent.permissionMode
  if (binding.scopeKind !== 'app' && binding.scopeKind !== 'thread') return undefined
  try {
    return assistantAgentMode(agent.provider)
  } catch {
    return undefined
  }
}

/**
 * Start a fresh chat for a per-channel app binding.
 * Returns the new chat id; caller (message-router) writes it back to the binding.
 */
/**
 * The agent context every turn of a binding's chat starts with. It decides the
 * session's MCP servers, so all turns of one chat must pass the same one.
 */
function scopedAgentContext(binding: ScopedChat): AgentMcpContext {
  // App bindings are channel sessions (scopeKey = channel id), thread bindings
  // thread sessions in a channel. The channel is forwarded to taskboard so tools
  // that need the source channel derive it here instead of trusting a
  // (frequently wrong) model-supplied id. Without it, chat-flow treats the chat
  // as a direct one and leaves out workspace_chat. The thread scopes
  // workspace_chat to that thread.
  const stream = _storage ? streamOfChat(_storage, binding) : null
  return {
    agentId: binding.agentId,
    projectId: binding.projectId ?? undefined,
    channelId: stream?.channelId,
    threadRootId: stream?.kind === 'thread' ? stream.rootMessageId : undefined,
  }
}

/**
 * Post a system notice where a channel or thread session's people will see it
 * (its channel, or its thread). Task / IM bindings have nowhere to post.
 */
function postBindingNotice(storage: Storage, binding: ScopedChat, content: string): void {
  const stream = streamOfChat(storage, binding)
  if (!stream) return
  const sysMsg = storage.createMessage({
    channelId: stream.channelId,
    threadRootId: stream.kind === 'thread' ? stream.rootMessageId : null,
    senderType: 'system',
    senderName: 'system',
    content,
  })
  publishChannelMessage(storage, sysMsg)
}

function chatLocation(storage: Storage, stream: SessionStream): string {
  const name = storage.getChannel(stream.channelId)?.name ?? String(stream.channelId)
  return streamTarget(name, stream)
}

// ---- Wake-up delivery ----

/** Most recent unread messages a wake-up prompt carries; older ones are pointed to read_history. */
const WAKE_MAX_MESSAGES = 30
const WAKE_EXCERPT_MAX_CHARS = 4000

type WakeBatch = { ids: number[]; omitted: number[]; claim: string }

function collectWakeMessages(
  storage: Storage,
  binding: ScopedChat,
  channelName: string,
): { messages: WakeMessages; batch: WakeBatch; files: FileUIPart[] } {
  const stream = streamOfChat(storage, binding)
  const unread = stream ? unreadIn(storage, binding.agentId, stream) : []
  const { shown, omitted } = selectWakeMessages(unread, WAKE_MAX_MESSAGES)
  const agent = storage.getAgent(binding.agentId)
  const owner = stream?.kind === 'thread' ? storage.getThread(stream.rootMessageId)?.ownerAgentId : null
  const ownerName = owner == null ? null : storage.getAgent(owner)?.name
  const identity = agent ? `You are @${agent.name}.${ownerName ? ` Thread owner: @${ownerName}.` : ''}` : undefined
  const lines = shown.map((m) => {
    const body =
      m.content.length <= WAKE_EXCERPT_MAX_CHARS
        ? m.content
        : `${m.content.slice(0, WAKE_EXCERPT_MAX_CHARS)}… (truncated — read_history has the full message)`
    return formatChannelMessage(m, channelName, body)
  })
  return {
    messages: { identity, lines, omitted: omitted.length },
    batch: { ids: shown.map((m) => m.id), omitted: omitted.map((m) => m.id), claim: randomUUID() },
    files: wakeImages(shown),
  }
}

/**
 * The images on the messages a turn starts with, as file parts: the model sees
 * them directly. The most recent ones win when there are more than a turn takes;
 * the rest stay reachable through the paths in each message's text.
 */
function wakeImages(messages: ChannelMessage[]): FileUIPart[] {
  // The same image posted twice is the same bytes (content-addressed): send it once.
  return latestUniqueImages(channelAttachmentFiles(messages.flatMap((m) => m.attachments ?? [])))
}

function latestUniqueImages(files: FileUIPart[]): FileUIPart[] {
  const latest = new Map<string, FileUIPart>()
  for (const file of files) {
    latest.delete(file.url)
    latest.set(file.url, file)
  }
  return [...latest.values()].slice(-MAX_MESSAGE_IMAGES)
}

/** Main-channel messages a thread session's first prompt shows from just before its root. */
const THREAD_CONTEXT_MESSAGES = 8

/**
 * The prompt a thread session's turn starts with. Its first turn gets the
 * message it is under and the channel messages before it; later turns only
 * what is new in the thread.
 */
function buildThreadTurnPrompt(
  storage: Storage,
  binding: ScopedChat,
  stream: Extract<SessionStream, { kind: 'thread' }>,
): { prompt: string; batch: WakeBatch; files: FileUIPart[] } {
  const channelName = storage.getChannel(stream.channelId)?.name ?? String(stream.channelId)
  const target = streamTarget(channelName, stream)
  const wake = collectWakeMessages(storage, binding, channelName)
  if (binding.firstStartedAt != null) {
    const followUp = getFollowUps(storage, binding.id)
    const prompt =
      followUp > 0
        ? buildPeerFollowUpPrompt(target, wake.messages, followUp >= MAX_AGENT_FOLLOW_UPS)
        : buildWakeUpPrompt(target, wake.messages)
    return { prompt, batch: wake.batch, files: wake.files }
  }
  const excerpt = (m: ChannelMessage) =>
    formatChannelMessage(
      m,
      channelName,
      m.content.length <= WAKE_EXCERPT_MAX_CHARS
        ? m.content
        : `${m.content.slice(0, WAKE_EXCERPT_MAX_CHARS)}… (truncated — read_history has the full message)`,
    )
  const root = storage.getChannelMessage(stream.rootMessageId)
  const context = storage
    .listMessages(stream.channelId, { before: stream.rootMessageId, limit: THREAD_CONTEXT_MESSAGES })
    .messages.map(excerpt)
  // A session starting over (reset, restart) has seen part of the thread
  // already: everything that is not unread now. Not "up to the read cursor" —
  // the agent's own replies never move its cursor, so its latest answer sat
  // past it and dropped out of both lists.
  const unreadIds = new Set(unreadIn(storage, binding.agentId, stream).map((m) => m.id))
  const earlier = storage
    .listThreadReplies(stream.rootMessageId)
    .filter((m) => !unreadIds.has(m.id))
    .slice(-WAKE_MAX_MESSAGES)
    .map(excerpt)
  const prompt = buildThreadStartPrompt({
    target,
    root: root ? formatChannelMessage(root, channelName) : '(the message is gone)',
    context,
    earlier,
    messages: wake.messages,
  })
  // The first turn also sees the images on the message the thread is under.
  const files = root ? latestUniqueImages([...wakeImages([root]), ...wake.files]) : wake.files
  return { prompt, batch: wake.batch, files }
}

/** Task sessions: how a human comment on the task reaches you and how to answer it. */
const TASK_COMMENT_PROMPT =
  'Comments a human leaves on your task arrive in this chat as `[New comment on task #N from <name>]: <comment>`. ' +
  'Act on them in this session — you already have the task; call get_project_task only if you need something ' +
  "you have not read yet, or if yours is a sub-task: its parent's description may have changed while you waited. " +
  'Your chat text is not shown on the task, so put any answer the human should see ' +
  'there in comment_project_task.'

export function scopedTurnProfile(binding: ScopedChat) {
  const storage = _storage
  const agent = storage?.getAgent(binding.agentId)
  if (!storage || !agent || binding.closedAt != null) throw new Error('Scoped chat unavailable')
  // The persona travels as session instructions, re-derived on EVERY start (not
  // just first startup) — providers bake instructions at session creation and
  // resume does not restore a previous value.
  let instructions = buildAgentSystemPrompt(
    agent,
    binding.scopeKind === 'task' ? 'task' : binding.projectId == null ? 'standalone' : 'channel',
  )
  // A task that is visible on Linear / GitHub gets told how to talk there and
  // how code leaves the worktree (design.md §12).
  if (binding.scopeKind === 'task') {
    // Human comments arrive as bare `[New comment on task #N from …]: …`
    // messages (task-human-actions.ts); the how-to-answer rule lives here so it
    // doesn't repeat in every comment's bubble.
    instructions += `\n\n${TASK_COMMENT_PROMPT}`
    if (taskHasSurfaces(Number(binding.scopeKey))) instructions += `\n\n${SURFACE_PROMPT}`
  }

  const stream = streamOfChat(storage, binding)
  const thread = stream?.kind === 'thread' ? storage.getThread(stream.rootMessageId) : null
  if (stream?.kind === 'thread') {
    const channelName = storage.getChannel(stream.channelId)?.name ?? String(stream.channelId)
    const ownerName = thread?.ownerAgentId != null ? (storage.getAgent(thread.ownerAgentId)?.name ?? null) : null
    if (thread?.separateDirectory)
      instructions += '\nThis thread has a separate working directory. Use the current directory for its files.'
    if (binding.workspaceId != null)
      instructions +=
        '\nThis thread has its own Git worktree. Work in the current directory and preserve other participants’ changes.'
    instructions += `\n\n${buildThreadSessionPrompt({
      target: streamTarget(channelName, stream),
      channelName,
      ownerName,
      isOwner: thread?.ownerAgentId === binding.agentId,
    })}`
  }
  return { instructions, agentContext: scopedAgentContext(binding), env: resolveAgentEnv(agent) }
}

async function startScopedChat(
  binding: ScopedChat,
  prompt: string,
  workspaceId: number | null,
  isRecovery: boolean,
  files: FileUIPart[] = [],
  batch?: WakeBatch,
  taskDelivery?: { id: string; beforeSend: () => void },
): Promise<number> {
  const storage = _storage
  if (!storage) throw new Error('Orchestrator not initialised')
  if (binding.scopeKind === 'task' && binding.projectId == null) {
    throw new Error(`binding ${binding.id} has no project_id — cannot start chat`)
  }

  const agent = storage.getAgent(binding.agentId)
  if (!agent) throw new Error(`agent ${binding.agentId} not found for binding ${binding.id}`)

  const isFirstStartup = binding.firstStartedAt == null && !isRecovery
  console.log(
    `[Orchestrator] startScopedChat: binding=${binding.id} scope=${binding.scopeDisplayName} ` +
      `agent=${agent.name}(${agent.id}) firstStartup=${isFirstStartup} chatId=${binding.id}`,
  )

  const { instructions } = scopedTurnProfile(binding)
  const stream = streamOfChat(storage, binding)
  let threadTitle: string | undefined
  if (stream?.kind === 'thread') {
    const channelName = storage.getChannel(stream.channelId)?.name ?? String(stream.channelId)
    const root = storage.getChannelMessage(stream.rootMessageId)
    const excerpt = (root?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    threadTitle = `#${channelName} thread${excerpt ? `: ${excerpt}` : ''}`
  }

  // A channel session is named after where it is and who: "#test · luna-dev".
  // Left unnamed it took its first prompt ("New messages in #test (now marked
  // read)…"), which is what its approval notifications and the sidebar showed.
  const channelTitle =
    stream?.kind === 'channel'
      ? `#${storage.getChannel(stream.channelId)?.name ?? stream.channelId} · ${agent.name}`
      : undefined
  const scopedTask = binding.scopeKind === 'task' ? storage.taskGet(Number(binding.scopeKey)) : null
  const sessionTitle = scopedTask ? `#${scopedTask.number} ${scopedTask.title}` : (threadTitle ?? channelTitle)
  // A title only applies when the chat is created; sessions from before this
  // (or a channel renamed since) are brought in line here.
  if (sessionTitle) {
    const chats = getChatStorage()
    if (chats && chats.getChatMeta(binding.id)?.title !== sessionTitle) {
      chats.updateChatConfig(binding.id, { title: sessionTitle })
    }
  }

  const messages: UIMessage[] = [
    {
      id: taskDelivery?.id ?? randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text: prompt }, ...files],
    },
  ]

  if (binding.projectId != null)
    emitProjectEvent(binding.projectId, {
      type: 'agent_status',
      agentId: agent.id,
      projectId: binding.projectId,
      status: 'active',
    })
  if (binding.scopeKind === 'task') taskTurnStartedAt.set(binding.id, Date.now())

  const watch = watchAgentChat(binding)
  let ctx
  try {
    ctx = await runChatTurn(
      {
        chatId: binding.id,
        requestId: taskDelivery?.id,
        messages,
        providerId: agent.provider,
        // An agent without a model (the hidden spec builders) runs on the provider's default.
        modelId: agent.model || undefined,
        modeId: scopedModeId(agent, binding),
        thinkingLevel: agent.thinkingLevel || undefined,
        workspaceId: workspaceId ?? undefined,
        // A task's session reads as the task in the tree, not as its long first prompt.
        ...(sessionTitle ? { title: sessionTitle } : {}),
        env: resolveAgentEnv(agent),
        instructions,
        agentContext: scopedAgentContext(binding),
      },
      {
        // A channel or thread session blocked on an approval or a question raises
        // an inbox row (and a phone push) like a chat you started: nobody watches
        // its own chat, and the channel may not be on screen. Task sessions have
        // their own task_needs_input.
        notifyInbox: binding.scopeKind === 'app' || binding.scopeKind === 'thread',
        onPart: watch.onPart,
        beforeSend: batch ? () => storage.beginStream(binding.id, batch.ids, batch.claim) : taskDelivery?.beforeSend,
        admission: taskDelivery ? 'idle-only' : undefined,
      },
    )
    if (batch) storage.finishStream(binding.id, batch.claim, batch.omitted, true)
  } catch (err) {
    if (batch) storage.finishStream(binding.id, batch.claim, batch.omitted, false)
    console.error(`[Orchestrator] startScopedChat: agent=${agent.name} binding=${binding.id} startChat FAILED:`, err)
    storage.updateScopedChat(binding.id, { status: 'idle' })
    taskTurnStartedAt.delete(binding.id)
    if (binding.projectId != null)
      emitProjectEvent(binding.projectId, {
        type: 'agent_status',
        agentId: agent.id,
        projectId: binding.projectId,
        status: 'idle',
      })

    // Surface the error in the channel or thread (task/linear bindings have
    // nowhere to post into; scopeKey is a task id / session id there).
    const errMsg = err instanceof Error ? err.message : String(err)
    // A spec ticket whose session cannot start would sit in "building" forever.
    if (binding.scopeKind === 'task')
      void onTicketTurnEnded(storage, Number(binding.scopeKey), errMsg, binding.id).catch(() => {})
    postBindingNotice(storage, binding, `${agent.name} failed to start: ${errMsg}`)
    if (stream?.kind === 'thread') emitThreadUpdated(storage, stream.rootMessageId)
    throw err
  }

  console.log(`[Orchestrator] startScopedChat: binding=${binding.id} chat started chatId=${ctx.chatId}`)
  if (stream?.kind === 'thread') emitThreadUpdated(storage, stream.rootMessageId)
  if (binding.scopeKind === 'task') recordTicketChat(storage, Number(binding.scopeKey), ctx.chatId)
  watch.follow(ctx)
  return ctx.chatId
}

/**
 * What a binding's turn is watched for while it runs (provider errors, the
 * task's Linear / GitHub mirror) and what follows once it ends.
 */
function watchAgentChat(binding?: ScopedChat): {
  onPart: (part: RuntimeStreamPart) => void
  follow: (ctx: ChatTurn) => void
} {
  // Task sessions mirror their stream to Linear / GitHub when the task has
  // surfaces (design.md §9). The bridge checks per part (memoized), because a
  // surface can attach after the session started — desktop dispatch first,
  // the Linear session only when someone delegates the published issue.
  const surfaceTaskId = binding?.scopeKind === 'task' ? Number(binding.scopeKey) : null
  const errors: string[] = []
  // A new chat's id arrives with the turn; parts before that wait for it.
  let chatId = binding?.id
  const early: RuntimeTextStreamPart[] = []
  const mirror = (id: number, part: RuntimeTextStreamPart): void => {
    try {
      if (_storage?.taskGet(surfaceTaskId!)?.executionChatId !== id) return
      observeTaskChatPart(surfaceTaskId!, id, part)
    } catch (err) {
      console.warn('[Orchestrator] surface observer failed:', err instanceof Error ? err.message : err)
    }
  }

  const onPart = (part: RuntimeStreamPart): void => {
    if (part.type === 'error') {
      const error = (part as { error?: unknown }).error
      errors.push(error instanceof Error ? error.message : String(error ?? 'Unknown error'))
    }
    if (surfaceTaskId == null || part.type === 'message-metadata' || part.type === 'injected-input') return
    const textPart = part as unknown as RuntimeTextStreamPart
    if (chatId === undefined) early.push(textPart)
    else mirror(chatId, textPart)
  }

  const follow = (ctx: ChatTurn): void => {
    chatId = ctx.chatId
    if (surfaceTaskId != null) for (const part of early.splice(0)) mirror(ctx.chatId, part)
    void ctx.ended
      .then(async (completion) => {
        const contextUsage = (completion.message?.metadata as { contextUsage?: { percentUsed?: number } } | undefined)
          ?.contextUsage
        const lastPercentUsed = contextUsage?.percentUsed ?? 0
        if (errors.length > 0) {
          console.error(`[Orchestrator] agent turn: chatId=${ctx.chatId} stream errors: ${errors.join('; ')}`)
        }
        console.log(
          `[Orchestrator] agent turn ended for chatId=${ctx.chatId}, contextUsage=${(lastPercentUsed * 100).toFixed(1)}%`,
        )

        const storage = _storage
        if (!storage) return
        const binding = storage.getScopedChat(ctx.chatId)
        if (!binding) {
          console.warn(`[Orchestrator] agent turn: no binding for chatId=${ctx.chatId}`)
          return
        }

        // Surface provider errors as system messages in the channel / thread.
        // (Not for task bindings: their scopeKey is a task id, not a channel.)
        if (errors.length > 0) {
          const agent = storage.getAgent(binding.agentId)
          postBindingNotice(
            storage,
            binding,
            `⚠ ${agent?.name ?? `Agent ${binding.agentId}`} provider error: ${errors.join('; ')}`,
          )
        }

        // Auto-compact if context usage exceeds threshold
        if (lastPercentUsed > AUTO_COMPACT_THRESHOLD) {
          const agent = storage.getAgent(binding.agentId)
          const providerId = agent?.provider ?? ''
          if (!SELF_COMPACTING_PROVIDERS.has(providerId)) {
            console.log(
              `[Orchestrator] agent turn: context at ${(lastPercentUsed * 100).toFixed(1)}% ` +
                `for binding ${binding.id} (${providerId}), triggering auto-compact`,
            )
            await triggerAutoCompact(binding).catch((err) => {
              console.error(`[Orchestrator] auto-compact failed for binding ${binding.id}:`, err)
            })
          } else {
            console.log(
              `[Orchestrator] agent turn: context at ${(lastPercentUsed * 100).toFixed(1)}% ` +
                `for binding ${binding.id} (${providerId}), skipping compact (provider self-compacts)`,
            )
          }
        }

        // A spec ticket's turn that ended without handing the ticket in gets a reminder (or blocks it).
        if (surfaceTaskId != null) {
          void onTicketTurnEnded(
            storage,
            surfaceTaskId,
            errors.length > 0 ? errors.join('; ') : undefined,
            binding.id,
          ).catch((err) => console.error('[Orchestrator] spec ticket turn-end hook failed:', err))
        }
        console.log(`[Orchestrator] agent turn: chatId=${ctx.chatId} finished, triggering handleScopedChatFinish`)
        handleScopedChatFinish(binding.id).catch((err) => {
          console.error('[Orchestrator] handleScopedChatFinish error:', err)
        })
      })
      .catch((err) => {
        console.error('[Orchestrator] agent turn follow-up error:', err)
        if (surfaceTaskId != null && _storage) {
          void onTicketTurnEnded(
            _storage,
            surfaceTaskId,
            err instanceof Error ? err.message : String(err),
            binding?.id,
          ).catch(() => {})
        }
      })
  }

  return { onPart, follow }
}

/** Called by agent-recovery.ts on startup to resume an agent binding with a recovery prompt. */
export async function wakeUpChatForRecovery(executionChatId: number): Promise<void> {
  const storage = _storage
  if (!storage) return
  const binding = storage.getScopedChat(executionChatId)
  if (!binding || (binding.scopeKind !== 'app' && binding.scopeKind !== 'thread')) return

  const stream = streamOfChat(storage, binding)
  const channel = stream ? storage.getChannel(stream.channelId) : null
  if (!stream || !channel) return

  storage.updateScopedChat(binding.id, { status: 'active' })
  // A thread session that never started gets its full first prompt instead.
  if (stream.kind === 'thread' && binding.firstStartedAt == null) {
    const turn = buildThreadTurnPrompt(storage, binding, stream)
    await startScopedChat(binding, turn.prompt, binding.workspaceId, true, turn.files, turn.batch)
    storage.updateScopedChat(binding.id, { firstStartedAt: Date.now() })
    return
  }
  const wake = collectWakeMessages(storage, binding, channel.name)
  await startScopedChat(
    binding,
    buildRecoveryPrompt(streamTarget(channel.name, stream), wake.messages),
    binding.workspaceId,
    true,
    wake.files,
    wake.batch,
  )
  storage.updateScopedChat(binding.id, { firstStartedAt: Date.now() })
}

// ---- Auto-compact ----

/**
 * Trigger a /compact command on an agent binding's chat to compress conversation history.
 * Used for providers that don't auto-compact (Claude, Codex).
 */
async function triggerAutoCompact(binding: ScopedChat): Promise<void> {
  const storage = _storage
  if (!storage) return
  if (binding.firstStartedAt == null) return

  const agent = storage.getAgent(binding.agentId)
  if (!agent) return

  const messages: UIMessage[] = [
    {
      id: randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text: '/compact' }],
    },
  ]

  try {
    const ctx = await runChatTurn({
      chatId: binding.id,
      messages,
      providerId: agent.provider,
      // An agent without a model (the hidden spec builders) runs on the provider's default.
      modelId: agent.model || undefined,
      modeId: scopedModeId(agent, binding),
      thinkingLevel: agent.thinkingLevel || undefined,
      workspaceId: binding.workspaceId ?? undefined,
      skipSnapshot: true,
      env: resolveAgentEnv(agent),
      // Same context as the session's own turns: anything else changes its MCP
      // servers, and with them the reuse fingerprint, rebuilding the session.
      agentContext: scopedAgentContext(binding),
    })

    await ctx.ended

    console.log(`[Orchestrator] auto-compact completed for binding ${binding.id}`)

    postBindingNotice(
      storage,
      binding,
      `${agent.name} conversation history compacted automatically (context was running low).`,
    )
  } catch (err) {
    console.error(`[Orchestrator] triggerAutoCompact failed for binding ${binding.id}:`, err)
  }
}

// ---- Project-level task dispatch (local Linear) ----

/**
 * Look up the (agent × task) execution binding, creating it on first dispatch.
 * Unlike channel bindings, each task gets its OWN worktree (independent
 * execution agent — no shared workspace), so the binding pins its own
 * workspace_id rather than reusing the agent's per-project one.
 */
function ensureTaskChat(
  storage: Storage,
  taskId: number,
  taskNumber: number,
  projectId: number,
  agentId: number,
  workspaceId: number | null,
): ScopedChat {
  const sessionKey = `task-${taskId}-${agentId}`
  const existing = storage.findScopedChat('task', String(taskId), agentId)
  if (existing) {
    storage.updateScopedChat(existing.id, {
      workspaceId: existing.workspaceId ?? workspaceId ?? undefined,
      agentSessionId: sessionKey,
    })
    return storage.getScopedChat(existing.id) ?? existing
  }
  return storage.ensureScopedChat({
    agentId,
    scopeKind: 'task',
    scopeKey: String(taskId),
    scopeDisplayName: `task-${taskNumber}`,
    channelKind: 'channel',
    projectId,
    workspaceId,
    status: 'offline',
    agentSessionId: sessionKey,
  })
}

/**
 * Give a spec its coordinator's session: a task binding on the spec itself, in
 * the spec's change worktree (no worktree of its own — it works on the change
 * branch). Recorded as the spec's binding, so a comment on the spec wakes it.
 * Null when the spec has no change worktree.
 */
export function attachSpecCoordinator(specId: number, agentId: number): ScopedChat | null {
  const storage = _storage
  if (!storage) return null
  const spec = storage.taskGet(specId)
  if (!spec || spec.workspaceId == null || !storage.getWorkspace(spec.workspaceId)) return null
  const binding = ensureTaskChat(storage, spec.id, spec.number, spec.projectId, agentId, spec.workspaceId)
  if (binding.workspaceId !== spec.workspaceId) storage.updateScopedChat(binding.id, { workspaceId: spec.workspaceId })
  if (spec.executionChatId !== binding.id || spec.assignedAgentId !== agentId) {
    storage.taskUpdate(
      spec.id,
      { executionChatId: binding.id, assignedAgentId: agentId },
      { type: 'system', name: 'OperonSpec' },
    )
    broadcastTask(storage, spec.id)
  }
  return storage.getScopedChat(binding.id) ?? binding
}

/**
 * Dispatch a project-level task to its assigned agent: provision a dedicated
 * per-task worktree, create a task-scoped binding, flip the task to
 * in_progress, and start the agent working on it. Progress narration into the
 * task activity feed arrives with the agent task tools (P4); for now the feed
 * records the dispatch + status events and the agent runs in its worktree.
 */
/** Dispatch refused because tasks this one is blocked by are not done yet. */
export class TaskBlockedError extends Error {
  constructor(readonly blockers: Task[]) {
    super(`Blocked by ${blockers.map((b) => `#${b.number} (${b.status})`).join(', ')} — finish those first`)
  }
}

/** Dispatch refused because the spec's design changed after it was approved. */
export class SpecDesignChangedError extends Error {
  constructor(readonly specNumber: number) {
    super(
      `The design of spec #${specNumber} changed after it was approved — re-approve it before starting more tickets`,
    )
  }
}

/** `note`: said to the agent after the task itself (a ticket handed over from another agent, say). */
export interface DispatchWorkspaceOptions {
  /** Saved on the task, so a later automatic start (in_progress with an assignee) runs the same way. */
  workspaceMode?: TaskWorkspaceMode
  /** `shared` only: which workspace; omit for the parent task's shared one, else the project's main workspace. */
  workspaceId?: number
}

/**
 * The workspace a shared-mode task runs in: the one asked for, else its parent's
 * (sub-tasks of a shared task stay with it), else the project's main workspace.
 */
export function resolveSharedWorkspace(
  storage: Pick<Storage, 'getProject' | 'getWorkspace' | 'listWorkspaces' | 'taskGet'>,
  task: Task,
  workspaceId: number | undefined,
): Workspace {
  const project = storage.getProject(task.projectId)
  if (!project) throw new Error(`Project ${task.projectId} not found`)
  const pick = (id: number | null | undefined) => {
    if (id == null) return null
    const ws = storage.getWorkspace(id)
    return ws && ws.projectId === task.projectId ? ws : null
  }
  if (workspaceId != null) {
    const ws = pick(workspaceId)
    if (!ws) throw new Error(`Workspace ${workspaceId} is not in this task's project`)
    return ws
  }
  const parent = task.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  const fromParent = parent?.workspaceMode === 'shared' ? pick(parent.workspaceId) : null
  if (fromParent) return fromParent
  const fromTask = task.workspaceMode === 'shared' ? pick(task.workspaceId) : null
  if (fromTask) return fromTask
  const main = storage
    .listWorkspaces(task.projectId)
    .find((w) => path.resolve(w.worktreePath) === path.resolve(project.rootPath))
  if (!main)
    throw new Error(
      `Project ${project.name} has no main workspace to share — open the project once, or dispatch to a new worktree`,
    )
  return main
}

/** A blocker builds what this task stands on; starting before it is done means starting without it. */
export function assertTaskReady(storage: Pick<TaskStorageAdapter, 'taskGet'>, task: Task): void {
  const blockers = (task.blockedBy ?? [])
    .map((id) => storage.taskGet(id))
    .filter((b): b is Task => b != null && b.status !== 'done' && b.status !== 'cancelled')
  if (blockers.length > 0) throw new TaskBlockedError(blockers)
}

/** A Bot was given a card that belongs to a Project, where agents do the work. */
export class ProjectTaskError extends Error {
  constructor(taskNumber: number, projectName: string) {
    super(
      `Task #${taskNumber} belongs to the project "${projectName}", so a bot can't take it. Dispatch it to an agent instead.`,
    )
  }
}

/** The Project whose card this is: bots don't work on those. Null for every other card. */
export function projectOfTask(task: Pick<Task, 'id' | 'parentTaskId'>): string | null {
  const store = getChatStorage()?.coordinators
  return store?.projectOfTask(selfNodeId(), task)?.name ?? null
}

export async function dispatchProjectTask(
  taskId: number,
  assignedAgentId: number,
  note?: string,
  options: DispatchWorkspaceOptions = {},
): Promise<void> {
  const storage = _storage
  if (!storage) throw new Error('Orchestrator not initialised')

  // A title left blank is being generated; the prompt opens with it, so give it
  // a few seconds before falling back to the placeholder.
  await waitForTaskTitle(taskId)
  const task = storage.taskGet(taskId)
  if (!task) throw new Error(`Task ${taskId} not found`)
  if (task.specStage != null) throw new Error('Use the Spec controls to run this task')
  const ownerProject = projectOfTask(task)
  if (ownerProject && !(task.parentTaskId != null && storage.taskGet(task.parentTaskId)?.specStage != null)) {
    throw new ProjectTaskError(task.number, ownerProject)
  }
  assertTaskReady(storage, task)
  // A ticket builds the design that was signed; if design.md moved on since, the
  // user signs the new text before more work starts from it.
  if (task.parentTaskId != null && (await specDesignChanged(storage, task.parentTaskId))) {
    throw new SpecDesignChangedError(storage.taskGet(task.parentTaskId)?.number ?? task.parentTaskId)
  }
  const project = storage.getProject(task.projectId)
  if (!project) throw new Error(`Project ${task.projectId} not found`)
  const agent = storage.getAgent(assignedAgentId)
  if (!agent) throw new Error(`Agent ${assignedAgentId} not found`)

  // Per-task worktree — independent execution agent, no shared workspace — unless
  // the task was sent to a shared workspace. A spec ticket always cuts its own
  // change-scoped branch `operon/task-<N>` off the spec's change branch: the
  // design lives there, and so does every ticket merged before it.
  const parentTask = task.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  const specParent = parentTask?.specStage != null ? parentTask : null
  const mode: TaskWorkspaceMode = specParent ? 'new' : (options.workspaceMode ?? task.workspaceMode)
  const shared = mode === 'shared'
  const workspace = shared
    ? resolveSharedWorkspace(storage, task, options.workspaceId)
    : specParent
      ? await provisionTaskWorkspace(assignedAgentId, task.projectId, {
          workspaceName: `${agent.name} · task #${task.number}`,
          branchName: changeBranchName(task.number),
          baseBranch: specParent.branchName ?? undefined,
          worktreeName: `task-${task.number}`,
        })
      : await provisionTaskWorkspace(assignedAgentId, task.projectId, {
          suffix: `task-${task.number}`,
          workspaceName: `${agent.name} · task #${task.number}`,
        })

  // A sub-task's own worktree belongs under the conversation of the parent task's
  // agent, like the worktree of an external agent a chat dispatched: out of the
  // top of the tree, with the sub-task's session nested under that conversation.
  if (!shared && !specParent && parentTask?.executionChatId != null && workspace.originChatId == null) {
    const parentChatId = parentTask.executionChatId
    if (parentChatId != null) storage.setWorkspaceOriginChat(workspace.id, parentChatId)
  }

  // A spec ticket carries its acceptance and interfaces in the description; the
  // design it implements lives on the spec's change branch, which this branch
  // was cut from.
  const specTicketPrompt = specParent
    ? `\nThis is a ticket of spec #${specParent.number}. Your branch was cut from the spec's change ` +
      `branch, so the design is already in your worktree: read ` +
      `\`${specDir(specParent.number)}/${SPEC_FILES.design}\` (and \`${SPEC_FILES.grounding}\` next to it) ` +
      `before coding, then build exactly this ticket — nothing another ticket owns. If the design ` +
      `contradicts itself in a small way, decide, write "Ruling: …, because …" in your report and keep ` +
      `going; stop only for something destructive or irreversible. When you finish, commit your work on ` +
      `this branch (the ticket is merged from its commits, so uncommitted changes are lost), then post your report ` +
      `with comment_project_task: what you built, the commands you actually ran with their results, every ruling, ` +
      `and anything that departs from the design. Then move the ticket to in_review — a separate reviewer reads that ` +
      `report against your diff, and either merges the ticket or sends its points back to you here.\n`
    : ''
  // An ordinary sub-task works under its parent's description, which
  // get_project_task returns along with the sibling tasks.
  const sharedParent = parentTask && !specParent ? parentTask : null
  const subtaskPrompt = sharedParent
    ? `\nThis is a sub-task of #${sharedParent.number}: ${sharedParent.title}. get_project_task also shows that parent's ` +
      `description and the sibling tasks. What the parent says applies to your work too; if it conflicts with your own ` +
      `description, stop and ask. Leave the siblings' work to them, and do not edit the parent's description.\n`
    : ''
  const coordinators = getChatStorage()?.coordinators
  const rulesPrompt = (coordinators ? taskProjectRules(coordinators, task) : [])
    .map(
      (rules) =>
        `\nRules for everyone working on the project "${rules.project}". Follow them; if one conflicts with your task, stop and ask.\n${rules.text}\n`,
    )
    .join('')
  // The prompt names the task and leaves its content to get_project_task: a
  // description or discussion can run long, and the tool pages through it
  // instead of landing all of it in one message. Comments left before dispatch
  // live only there, so the read is not optional.
  const readFirstPrompt =
    `\nBefore you start, read the task with get_project_task(task: ${task.number}) — its description ` +
    `and the discussion on it are not repeated here. Long tasks come back in pages: keep calling it ` +
    `with the offset it gives you until you have read everything, then start.\n`
  const taskPrompt =
    `You've been assigned task #${task.number}: ${task.title}\n` +
    readFirstPrompt +
    subtaskPrompt +
    specTicketPrompt +
    rulesPrompt +
    (shared
      ? `\nYou are working in the shared workspace "${workspace.name}" (\`${workspace.worktreePath}\`, ` +
        `currently on \`${workspace.branchName}\`). It is not yours alone: the user and other agents may be ` +
        `editing here too. Change only what this task needs, never reset, stash, check out or discard changes ` +
        `you did not make, and do not commit unless the task asks you to.\n\n`
      : `\nYou are working on branch \`${workspace.branchName}\` in a dedicated worktree — ` +
        `this is your isolated workspace for this task. Implement it here.\n\n`) +
    `Report progress with comment_project_task(task: ${task.number}, body: "...") as you go — ` +
    `when you start, hit a milestone, finish, or get blocked. When your work is ready for ` +
    `human review, call update_project_task(task: ${task.number}, status: "in_review"). ` +
    `Use get_project_task(task: ${task.number}) anytime to re-read the spec and discussion.` +
    (specParent
      ? ''
      : `\n\nIf the user asks for parts of this work to go to other agents, don't do those parts yourself: ` +
        `propose them with propose_subtasks(task: ${task.number}, items: [...]) and end your turn — the user ` +
        `confirms each sub-task's agent and workspace on the board.`) +
    (note ? `\n\n${note}` : '')

  // Images on the description and on comments left before dispatch: the agent
  // reads those comments as text (get_project_task) but can only see images sent as files.
  const descriptionFiles = taskAttachmentFiles(
    [
      ...task.attachments,
      ...(sharedParent?.attachments ?? []),
      ...storage
        .taskListActivity(taskId)
        .filter((a) => a.kind === 'comment')
        .flatMap(activityAttachments),
    ].slice(0, 20),
  )
  const store = getChatStorage()?.coordinators
  if (!store) throw new Error('Task inbox unavailable')
  const { binding, key } = store.write(() => {
    const latest = storage.taskGet(taskId)
    if (!latest || latest.assignedAgentId !== task.assignedAgentId || latest.executionChatId !== task.executionChatId) {
      throw new Error('Task assignment changed while preparing workspace')
    }
    const binding = ensureTaskChat(storage, taskId, task.number, task.projectId, assignedAgentId, workspace.id)

    storage.taskUpdate(
      taskId,
      {
        status: 'in_progress',
        assignedAgentId,
        // A shared workspace's branch is not this task's: Done has nothing of its own to merge.
        branchName: shared ? null : workspace.branchName,
        workspaceId: workspace.id,
        workspaceMode: mode,
        executionChatId: binding.id,
      },
      { type: 'agent', id: assignedAgentId, name: agent.name },
    )
    const dispatch = storage.taskAppendActivity(taskId, {
      kind: 'dispatch',
      actorType: 'system',
      actorName: 'system',
      body: shared
        ? `Dispatched to ${agent.name} in shared workspace ${workspace.name}`
        : `Dispatched to ${agent.name}`,
      meta: shared
        ? {
            agentId: assignedAgentId,
            workspaceMode: 'shared',
            workspaceId: workspace.id,
            workspaceName: workspace.name,
          }
        : { agentId: assignedAgentId, branch: workspace.branchName },
    })
    const key = 'task/dispatch/' + dispatch.id
    new AgentInbox(store.db).enqueue('task', binding.id, key, { notification: taskPrompt, files: descriptionFiles })
    return { binding, key }
  })
  broadcastTask(storage, taskId)
  // The first ticket under way puts the spec itself in progress.
  if (specParent && specParent.status === 'todo') {
    storage.taskUpdate(specParent.id, { status: 'in_progress' }, { type: 'system', name: 'system' })
    broadcastTask(storage, specParent.id)
  }

  if (!(await scheduleTask(store, binding.id, key))) {
    throw new Error('Task dispatch was not confirmed')
  }
}

/**
 * Auto-start execution for a task that just became runnable — the analog of
 * clicking Dispatch, triggered whenever a task transitions into `in_progress`
 * with an assignee (board edit, dispatch_project_task, update_project_task). Without this, setting
 * a task to in_progress only writes DB state and no agent ever runs.
 *
 * Idempotent and guarded:
 *  - skips unless assigned and `in_progress`
 *  - skips a spec parent (it coordinates; its tickets get dispatched)
 *  - skips if a live execution session already exists for the task
 * Errors are logged, never thrown — callers fire-and-forget.
 */
export async function maybeAutoDispatchTask(taskId: number): Promise<void> {
  const storage = _storage
  if (!storage) return
  const task = storage.taskGet(taskId)
  if (!task || task.assignedAgentId == null || task.status !== 'in_progress') return
  // A spec parent is a coordinator — its tickets execute, not it.
  if (task.specStage != null) return
  // Already running? A live task binding (active/idle with a chat) means an
  // execution session exists — don't start a second one. A binding without a
  // worktree is not one: Done removed it, and a reopened task needs it back.
  const existing = storage.findScopedChat('task', String(taskId), task.assignedAgentId)
  if (
    existing?.firstStartedAt != null &&
    existing.workspaceId != null &&
    (existing.status === 'active' || existing.status === 'idle')
  ) {
    return
  }
  try {
    await dispatchProjectTask(taskId, task.assignedAgentId)
  } catch (err) {
    console.error(`[AutoDispatch] task ${taskId} auto-start failed:`, err)
  }
}

/**
 * A task entering in_review is a review state only. It intentionally does not
 * merge anything: the human reviewer marks the task done after reviewing, and
 * that done action performs the merge.
 *
 * Best-effort: errors are logged/recorded, never thrown — callers fire-and-forget.
 */
export async function maybeAutoIntegrate(taskId: number, toStatus: TaskStatus, _actor: ChangeActor): Promise<void> {
  const storage = _storage
  if (!storage) return
  const task = storage.taskGet(taskId)
  if (!task || task.parentTaskId == null || toStatus !== 'in_review') return
  // A spec ticket is reviewed by an agent from another family, not by a person.
  if (isReviewedTicket(storage, taskId)) onTicketInReview(storage, taskId)
}

/** `pending`: not done, but under way — the spec's coordinator is resolving a sign-off conflict. */
type CompletionResult = { ok: true } | { ok: false; reason: string; pending?: true }

function isNothingToCommit(err: unknown): boolean {
  return /nothing to commit|no changes added to commit|working tree clean/i.test(
    err instanceof Error ? err.message : String(err),
  )
}

async function commitOutstandingTaskWork(taskId: number): Promise<void> {
  const storage = _storage
  if (!storage) return
  const task = storage.taskGet(taskId)
  if (!task || task.workspaceId == null) return
  const ws = storage.getWorkspace(task.workspaceId)
  if (!ws) return
  try {
    await commit(ws.worktreePath, `task #${task.number}: finalize before merge`, {
      includeUnstaged: true,
    })
  } catch (err) {
    if (!isNothingToCommit(err)) throw err
  }
}

async function mergeTaskBranchToDefault(taskId: number, actor: ChangeActor): Promise<CompletionResult> {
  const storage = _storage
  if (!storage) return { ok: false, reason: 'orchestrator not initialised' }
  const task = storage.taskGet(taskId)
  if (!task) return { ok: false, reason: `Task ${taskId} not found` }
  if (!task.branchName || task.workspaceId == null) return { ok: true }
  const project = storage.getProject(task.projectId)
  if (!project) return { ok: false, reason: `Project ${task.projectId} not found` }

  try {
    await commitOutstandingTaskWork(taskId)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'commit before merge failed' }
  }

  const status = await getStatus(project.rootPath)
  const expected = await getDefaultLocalBranch(project.rootPath)
  if (expected && status.current !== expected) {
    return {
      ok: false,
      reason: `main worktree is on ${status.current ?? '(detached)'}, expected ${expected}`,
    }
  }
  if (status.files.length > 0) {
    return {
      ok: false,
      reason: `main worktree has uncommitted changes; merge ${task.branchName} manually after cleaning it`,
    }
  }

  try {
    await mergeBranch(project.rootPath, task.branchName, `Merge task #${task.number}: ${task.title}`)
    storage.taskAppendActivity(task.id, {
      kind: 'system',
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      body: `Merged \`${task.branchName}\` into ${expected ?? status.current ?? 'main'}`,
      meta: { event: 'branch.merged', branch: task.branchName, target: expected ?? status.current ?? 'main' },
    })
    broadcastTask(storage, task.id)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'merge to main failed' }
  }
}

/**
 * A ticket's branch conflicts with the change branch (another ticket touched the
 * same lines). Git cannot settle it, so the ticket goes back to its own agent —
 * it knows the code — to merge the change branch in, resolve, re-check and
 * return to review. Without an agent there is nobody to hand it to.
 */
async function handBackMergeConflict(task: Task, parent: Task, err: MergeConflictError): Promise<CompletionResult> {
  const storage = _storage
  if (!storage) return { ok: false, reason: 'orchestrator not initialised' }
  const files = err.files.length > 0 ? err.files.join(', ') : 'unknown files'
  const agent = task.assignedAgentId != null ? storage.getAgent(task.assignedAgentId) : null
  if (task.executionChatId == null || !agent) {
    return {
      ok: false,
      reason: `Merging into ${parent.branchName} conflicts in ${files}, and no agent is assigned to resolve it — merge it by hand.`,
    }
  }
  storage.taskUpdate(task.id, { status: 'in_progress' }, { type: 'system', name: 'system' })
  storage.taskAppendActivity(task.id, {
    kind: 'system',
    actorType: 'system',
    actorName: 'system',
    body: `Merging into \`${parent.branchName}\` conflicted in ${files}. Sent back to ${agent.name} to resolve.`,
    meta: { event: 'merge.conflict', target: parent.branchName, files: err.files },
  })
  broadcastTask(storage, task.id)
  await wakeTaskChat(
    task.executionChatId,
    `Marking task #${task.number} done failed: merging your branch \`${task.branchName}\` into \`${parent.branchName}\` ` +
      `conflicts in ${files} — another ticket changed the same code. Merge \`${parent.branchName}\` into your branch, ` +
      `resolve the conflicts so both tickets' changes survive (never drop the other ticket's work), re-run the checks ` +
      `your acceptance criteria name, commit the merge, then call update_project_task(task: ${task.number}, status: "in_review").`,
  )
  return {
    ok: false,
    reason: `Merge conflict in ${files} — sent back to ${agent.name} to resolve. Mark it Done again once it is back in review.`,
  }
}

/**
 * Land a reviewed spec ticket: merge it into the spec's change branch, mark it
 * done, reclaim its worktree, and let the build stage start what it unblocked.
 * The ticket's review passing and a person marking it Done both end here. A
 * merge conflict sends it back to its own implementer (`handedBack`).
 */
export async function landSpecTicket(
  taskId: number,
  actor: ChangeActor,
): Promise<CompletionResult | { ok: false; reason: string; handedBack: true }> {
  const storage = _storage
  if (!storage) return { ok: false, reason: 'orchestrator not initialised' }
  const task = storage.taskGet(taskId)
  const parent = task?.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  if (!task || !parent || parent.specStage == null) return { ok: false, reason: `Task ${taskId} is not a spec ticket` }
  if (task.status !== 'in_review')
    return { ok: false, reason: 'subtask must be In Review before it can be marked Done' }
  try {
    await mergeChildIntoParent(storage, taskId, actor)
  } catch (err) {
    if (err instanceof MergeConflictError) {
      const handed = await handBackMergeConflict(task, parent, err)
      if (handed.ok || task.executionChatId == null || task.assignedAgentId == null) return handed
      onTicketSentBack(storage, parent.id, taskId)
      return { ok: false, reason: handed.reason, handedBack: true }
    }
    return { ok: false, reason: err instanceof Error ? err.message : 'merge into parent failed' }
  }
  storage.taskUpdate(taskId, { status: 'done' }, { type: actor.type, id: actor.id ?? undefined, name: actor.name })
  broadcastTask(storage, taskId)
  await cleanupTaskWorktree(taskId)
  await onTicketLanded(storage, parent.id, taskId)
  return { ok: true }
}

/**
 * Human "Done" path after review. The task is marked done only after the relevant
 * merge succeeds: spec tickets merge into their spec's change branch; ordinary
 * tasks and spec parents merge their branch into the default branch.
 */
export async function completeTaskAfterHumanReview(taskId: number, actor: ChangeActor): Promise<CompletionResult> {
  const storage = _storage
  if (!storage) return { ok: false, reason: 'orchestrator not initialised' }
  const task = storage.taskGet(taskId)
  if (!task) return { ok: false, reason: `Task ${taskId} not found` }
  if (
    task.executionChatId != null &&
    !storage.getChatScope(task.executionChatId) &&
    isChatTurnBusy(task.executionChatId)
  ) {
    return {
      ok: false,
      reason: `The conversation working on task #${task.number} is still running. Wait for it or stop it, then mark the task done.`,
    }
  }

  // A shared-mode task changed a workspace it does not own: nothing of its own to
  // merge, and the workspace stays.
  if (task.workspaceMode === 'shared' && task.specStage == null) {
    storage.taskUpdate(taskId, { status: 'done' }, { type: actor.type, id: actor.id ?? undefined, name: actor.name })
    broadcastTask(storage, taskId)
    return { ok: true }
  }

  // A ticket of an OperonSpec merges into the spec's change branch; a person's
  // Done is the way past its automatic review.
  const changeParent = task.parentTaskId != null ? storage.taskGet(task.parentTaskId) : null
  if (changeParent?.specStage != null) {
    const landed = await landSpecTicket(taskId, actor)
    return landed.ok ? landed : { ok: false, reason: landed.reason }
  }
  const specWorkspace =
    task.specStage != null && task.workspaceId != null ? storage.getWorkspace(task.workspaceId) : null
  if (task.specStage != null) {
    const open = storage.taskListChildren(task.id).filter((c) => c.status !== 'done' && c.status !== 'cancelled')
    if (open.length > 0) {
      return { ok: false, reason: `Tickets still open: ${open.map((c) => `#${c.number}`).join(', ')}` }
    }
    const run = storage.specRunGet(task.id)
    if (run?.stage === 'integrating') {
      return {
        ok: false,
        reason:
          'The coordinator is still resolving the conflict from the last sign-off; sign off once it has been reviewed.',
        pending: true,
      }
    }
    if (!specWorkspace) return { ok: false, reason: `Spec #${task.number} has lost its change worktree` }
    try {
      await restoreSpecFiles(storage, {
        taskId: task.id,
        taskNumber: task.number,
        worktreePath: specWorkspace.worktreePath,
      })
    } catch (error) {
      return {
        ok: false,
        reason: `Could not restore the spec's files: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    // What lands is what was reviewed: a commit since then would ride in unseen.
    if (run?.stage === 'awaiting_signoff') {
      const unreviewed = await unreviewedFiles(storage, task)
      if (unreviewed.length > 0) {
        const files =
          unreviewed
            .slice(0, 5)
            .map((f) => `\`${f}\``)
            .join(', ') + (unreviewed.length > 5 ? ` and ${unreviewed.length - 5} more` : '')
        return {
          ok: false,
          reason:
            `\`${task.branchName}\` changed after its review, in ${files}, and nobody has reviewed that. ` +
            'Request changes to have the change reviewed again, then sign off.',
        }
      }
    }
    // Integrate the latest default branch before archiving the execution files.
    if (specWorkspace) {
      try {
        const project = storage.getProject(task.projectId)
        if (project) {
          const target = (await getDefaultLocalBranch(project.rootPath)) ?? (await getCurrentBranch(project.rootPath))
          if (target)
            await mergeBranch(
              specWorkspace.worktreePath,
              target,
              `Merge ${target} into ${task.branchName} before sign-off`,
            )
        }
      } catch (err) {
        if (err instanceof MergeConflictError) {
          const files = err.files.join(', ') || 'some files'
          // The coordinator resolves it on the change branch; the resolution is reviewed before gate 2 again.
          if (run?.stage === 'awaiting_signoff' && (await startIntegration(storage, task, err.branch, err.files))) {
            return {
              ok: false,
              pending: true,
              reason:
                `${err.branch} has changed since this spec branched, and merging it in conflicts in ${files}. ` +
                "The spec's coordinator is resolving it; once a reviewer has checked the result, sign off again.",
            }
          }
          return {
            ok: false,
            reason:
              `The default branch has changed since this spec branched, and merging it in conflicts in ${files}. ` +
              `Request changes asking for ${err.branch} to be merged in and the conflicts resolved — that is built and reviewed ` +
              `like any ticket — then sign off again.`,
          }
        }
        return {
          ok: false,
          reason: `Could not prepare the spec for sign-off: ${err instanceof Error ? err.message : String(err)}`,
        }
      }
    }
  }

  let merged: CompletionResult
  if (specWorkspace) {
    const loc: SpecLocation = { taskId: task.id, taskNumber: task.number, worktreePath: specWorkspace.worktreePath }
    try {
      merged = await withSpecFilesArchived(storage, loc, () => mergeTaskBranchToDefault(taskId, actor))
    } catch (error) {
      return {
        ok: false,
        reason: `Could not archive the spec's files: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  } else {
    merged = await mergeTaskBranchToDefault(taskId, actor)
  }
  if (!merged.ok) return merged
  // Gate 2 signed: the spec's change is in the default branch.
  if (task.specStage != null) storage.specRunUpdate(taskId, { stage: 'done', error: null })

  storage.taskUpdate(taskId, { status: 'done' }, { type: actor.type, id: actor.id ?? undefined, name: actor.name })
  broadcastTask(storage, taskId)
  await cleanupTaskWorktree(taskId)
  return { ok: true }
}

/**
 * Reclaim a task's worktree + workspace row — after its merge (done), or when it
 * is archived or cancelled. Force-removes the git worktree DIRECTORY only — the
 * branch is kept (its commits live on, reach main via the change merge, and let
 * `restoreSpecWorktree` check it out again). Drops the workspace row and clears
 * the now-dangling pointers on the task + its binding so a later re-dispatch
 * re-provisions cleanly. Best-effort: failures are logged, never thrown.
 */
export async function cleanupTaskWorktree(taskId: number): Promise<void> {
  const storage = _storage
  if (!storage) return
  const task = storage.taskGet(taskId)
  if (!task || task.workspaceId == null) return
  // Not the task's to remove: a shared workspace outlives every task run in it.
  if (task.workspaceMode === 'shared') return
  const staleWsId = task.workspaceId
  const ws = storage.getWorkspace(staleWsId)
  const project = storage.getProject(task.projectId)
  if (ws && project && path.resolve(ws.worktreePath) !== path.resolve(project.rootPath)) {
    try {
      if (existsSync(ws.worktreePath)) await worktreeRemove(project.rootPath, ws.worktreePath, true)
      else await worktreePrune(project.rootPath)
    } catch (err) {
      console.warn(`[Cleanup] worktree remove failed for task ${taskId}:`, err)
    }
  }
  // Its conversations outlive the worktree: they carry on in the repository's main workspace.
  const main =
    project &&
    storage.listWorkspaces(project.id).find((w) => path.resolve(w.worktreePath) === path.resolve(project.rootPath))
  const history = getChatStorage()
  if (main && main.id !== staleWsId && history) {
    for (const chatId of taskConversationsIn(history, storage, taskId, staleWsId))
      history.updateChatConfig(chatId, { workspaceId: main.id })
  }
  forgetWorkspace(storage, task.projectId, staleWsId)
}

/** The conversations this card was dispatched to, now and before, that live in the workspace about to go. */
function taskConversationsIn(
  history: ChatStorageAdapter,
  storage: Storage,
  taskId: number,
  workspaceId: number,
): number[] {
  return storage.taskListActivity(taskId).flatMap((a) => {
    const chatId = a.kind === 'dispatch' && typeof a.meta?.chatId === 'number' ? a.meta.chatId : null
    return chatId != null && history.getChatMeta(chatId)?.workspaceId === workspaceId ? [chatId] : []
  })
}

/**
 * Drop a workspace row and every pointer at it — the tasks and task bindings that
 * ran in it — so nothing dangles and a later dispatch provisions afresh.
 */
function forgetWorkspace(storage: Storage, projectId: number, workspaceId: number): void {
  const ws = storage.getWorkspace(workspaceId)
  storage.deleteWorkspace(workspaceId)
  if (ws) void RewindService.removeRepo(ws.worktreePath)
  for (const task of storage.taskList({ projectId, includeArchived: true })) {
    if (task.workspaceId !== workspaceId) continue
    storage.taskUpdate(task.id, { workspaceId: null }, { type: 'system', name: 'system' })
    broadcastTask(storage, task.id)
  }
  for (const binding of storage.listScopedChats({ scopeKind: 'task', projectId })) {
    if (binding.workspaceId === workspaceId) storage.updateScopedChat(binding.id, { workspaceId: null })
  }
}

/** Archived or cancelled: the task is set aside, and nothing should keep running for it. */
function isParked(task: Task): boolean {
  return task.archivedAt != null || task.status === 'cancelled'
}

/**
 * Every task write passes through `onTaskChange`, so this is where a task that
 * was just set aside gives its worktree back — whichever path archived or
 * cancelled it — and an open spec brought back gets its change worktree again.
 */
function onTaskChanged(before: Task, after: Task): void {
  if (_storage && before.executionChatId != null && before.executionChatId !== after.executionChatId) {
    const old = _storage.getChatScope(before.executionChatId)
    if (old)
      void resetScopedChat(_storage, old, false).catch((err) => console.warn('[task] Cannot stop old execution', err))
  }
  if (!isParked(before) && isParked(after)) {
    void reclaimParkedTaskWorktree(after.id).catch((err) =>
      console.warn(`[Cleanup] reclaim failed for task ${after.id}:`, err),
    )
  } else if (isParked(before) && !isParked(after)) {
    void restoreSpecWorktree(after.id).catch((err) =>
      console.warn(`[Cleanup] spec worktree restore failed for task ${after.id}:`, err),
    )
  }
}

/** Stop what still runs in a parked task's worktree, then delete it. */
async function reclaimParkedTaskWorktree(taskId: number): Promise<void> {
  const storage = _storage
  if (!storage) return
  const task = storage.taskGet(taskId)
  if (!task || task.workspaceId == null) return
  stopDesignRun(task.id)
  const binding = task.executionChatId != null ? storage.getScopedChat(task.executionChatId) : null
  if (binding?.firstStartedAt != null) abortChat(binding.id)
  if (!binding && task.executionChatId != null && isChatTurnBusy(task.executionChatId)) {
    abortChat(task.executionChatId)
    await waitForChatTurnIdle(task.executionChatId)
  }
  await cleanupTaskWorktree(task.id)
}

/**
 * Give an open spec back its change worktree after it was archived or cancelled
 * and then brought back: the spec's files live on its branch, and every spec
 * step reads them from this worktree. Ordinary tasks and spec tickets don't need
 * this — dispatch provisions their worktree on demand.
 */
export async function restoreSpecWorktree(taskId: number): Promise<boolean> {
  const storage = _storage
  if (!storage) return false
  const task = storage.taskGet(taskId)
  if (!task || task.specStage == null || task.specStage === 'done') return false
  if (task.workspaceId != null || !task.branchName || isParked(task) || task.status === 'done') return false
  const project = storage.getProject(task.projectId)
  if (!project) return false
  if (!(await localBranchExists(project.rootPath, task.branchName))) return false
  const worktreePath = worktreePathFor(project.id, project.rootPath, `task-${task.number}`)
  const registered = (await worktreeList(project.rootPath)).some(
    (w) => path.resolve(w.path) === path.resolve(worktreePath),
  )
  if (!registered) {
    if (existsSync(worktreePath)) {
      console.warn(`[Cleanup] can't restore spec #${task.number}: ${worktreePath} exists but isn't a worktree`)
      return false
    }
    await fs.mkdir(path.dirname(worktreePath), { recursive: true })
    await worktreeAdd(project.rootPath, worktreePath, task.branchName, false)
  }
  const workspace = storage.createWorkspace(project.id, {
    name: `Spec · task #${task.number}`,
    branchName: task.branchName,
    worktreePath,
  })
  storage.taskUpdate(task.id, { workspaceId: workspace.id }, { type: 'system', name: 'system' })
  broadcastTask(storage, task.id)
  return true
}

/**
 * Wake an idle/offline task binding with a notification (e.g. a comment on its
 * task) — the local analog of Linear's "post a comment to resurrect the
 * session". Reuses deliverToChat: injects into the running chat, or starts a
 * fresh one with the notification as the prompt. Returns false if it couldn't
 * be woken.
 */
/** Stop a task's running turn; its session stays, to be woken again. False when nothing was running. */
export function stopTaskSession(taskId: number): boolean {
  const storage = _storage
  const task = storage?.taskGet(taskId)
  const binding = task?.executionChatId != null ? storage?.getScopedChat(task.executionChatId) : null
  if (!storage || !binding?.firstStartedAt) return false
  const stopped = abortChat(binding.id)
  if (stopped) storage.updateScopedChat(binding.id, { status: 'idle' })
  return stopped
}

/**
 * Take a task off its session — to hand it to another agent. The turn is
 * stopped, the session torn down and the task no longer points at it, so how
 * that turn ends is not the task's business any more. The worktree stays: the
 * next session picks up where this one left off.
 */
export async function detachTaskSession(taskId: number): Promise<void> {
  const storage = _storage
  const task = storage?.taskGet(taskId)
  if (!storage || !task || task.executionChatId == null) return
  const binding = storage.getScopedChat(task.executionChatId)
  if (binding) await resetScopedChat(storage, binding, false)
  else storage.taskUpdate(taskId, { executionChatId: null }, { type: 'system', name: 'OperonSpec' })
  broadcastTask(storage, taskId)
}

// A task belongs to the execution that received it, even across restarts.
const taskDrains = new Map<number, Promise<boolean>>()

async function deliverTask(store: CoordinatorStore, chatId: number, key: string): Promise<boolean> {
  const storage = store.storage
  const inbox = new AgentInbox(store.db)
  const id = randomUUID()
  const [row] = inbox.claim('task', chatId, id, 1, { key })
  if (!row) return false
  let sending = false
  // A card's own conversation (not a Bot's task session) is delivered to like any other chat.
  const conversation = !storage.getChatScope(chatId)
  const stillAssigned = () => {
    if (!storage.taskGetByConversation(chatId)) throw new Error('Task execution changed')
  }
  const current = () => {
    const chat = storage.getScopedChat(chatId)
    const task = chat?.scopeKind === 'task' && chat.closedAt == null ? storage.taskGet(Number(chat.scopeKey)) : null
    if (!chat || task?.executionChatId !== chatId || task.assignedAgentId !== chat.agentId) {
      throw new Error('Task execution changed')
    }
    return chat
  }
  try {
    const { notification, files } = JSON.parse(row.payload) as { notification: string; files: FileUIPart[] }
    const { deliverChatMessage } = await import('../ai/chat-delivery.js')
    const message: UIMessage = { id, role: 'user', parts: [{ type: 'text', text: notification }, ...files] }
    const check = conversation ? stillAssigned : current
    // A project thread gets its instructions from the project, in the default start.
    const start = conversation
      ? storage.getChatMeta(chatId)?.metadata?.externalAgent
        ? undefined
        : (await import('../task-conversation.js')).startTaskConversationTurn
      : undefined
    const result = await deliverChatMessage(
      chatId,
      message,
      id,
      'auto',
      check,
      (mode) => {
        check()
        if (!inbox.mark('task', chatId, id, mode)) throw new Error('Task message revoked')
        sending = mode !== 'rejected'
      },
      conversation
        ? start && ((beforeSend) => start(storage, chatId, message, beforeSend))
        : async (beforeSend) => {
            const binding = current()
            storage.updateScopedChat(chatId, { status: 'active' })
            await startScopedChat(binding, notification, binding.workspaceId ?? null, false, files, undefined, {
              id,
              beforeSend,
            })
            storage.updateScopedChat(chatId, { firstStartedAt: binding.firstStartedAt ?? Date.now() })
          },
    )
    const state = result.delivery === 'unknown' ? 'uncertain' : result.delivery === 'cancelled' ? 'cancelled' : 'done'
    inbox.settle('task', chatId, id, state)
    return state === 'done'
  } catch (err) {
    if (store.db.open) inbox.settle('task', chatId, id, sending ? 'uncertain' : 'failed')
    console.warn('[TaskInbox] Delivery failed', chatId, err)
    return false
  }
}

export function scheduleTask(store: CoordinatorStore, chatId: number, key: string) {
  const previous = taskDrains.get(chatId) ?? Promise.resolve(true)
  const run = () => deliverTask(store, chatId, key)
  const next = previous.then(run, run).finally(() => {
    if (taskDrains.get(chatId) === next) taskDrains.delete(chatId)
  })
  taskDrains.set(chatId, next)
  return next
}

export function recoverTaskInbox(store: CoordinatorStore) {
  const chats = new AgentInbox(store.db).recover('task')
  const pending = store.db
    .prepare(
      `SELECT event_key FROM agent_inbox WHERE policy='task' AND recipient_node=''
    AND recipient_chat_id=? AND state='pending' ORDER BY id`,
    )
    .pluck()
  for (const chatId of chats) {
    for (const key of pending.all(chatId) as string[]) {
      void scheduleTask(store, chatId, key).catch((err) => console.warn('[TaskInbox] Recovery failed', err))
    }
  }
}

export function wakeTaskChat(
  executionChatId: number,
  notification: string,
  files: FileUIPart[] = [],
  source: string = randomUUID(),
): Promise<boolean> {
  const store = getChatStorage()?.coordinators
  if (!store || !_storage) return Promise.resolve(false)
  const key = 'task/' + source
  const queued = new AgentInbox(store.db).enqueue('task', executionChatId, key, { notification, files })
  if (!queued) {
    const state = store.db
      .prepare(
        `SELECT state FROM agent_inbox WHERE policy='task' AND event_key=?
      AND recipient_chat_id=?`,
      )
      .pluck()
      .get(key, executionChatId)
    return Promise.resolve(state === 'done' || state === 'claimed' || state === 'pending')
  }
  return scheduleTask(store, executionChatId, key)
}

/**
 * Task bindings have no unread re-wake loop — a finished task turn simply
 * settles idle (so the assignee's live dot reflects it). Modeled as a
 * degenerate driver adapter: getUnreadCount is always 0, so handleScopedChatFinish
 * takes the idle branch and onIdle emits the status event.
 */
const taskFinishAdapter: ChatPlatformAdapter = {
  scopeKinds: new Set(['task']),
  logTag: 'TaskInbox',
  buildInjectNotification: () => '',
  ensureWorkspace: (binding) => Promise.resolve(binding.workspaceId ?? null),
  startChat: () => {
    throw new Error('task finish never re-wakes')
  },
  getUnreadCount: () => 0,
  onBreakerTrip: () => {},
  onIdle: (binding) => {
    if (binding.projectId != null) {
      emitProjectEvent(binding.projectId, {
        type: 'agent_status',
        agentId: binding.agentId,
        projectId: binding.projectId,
        status: 'idle',
      })
    }
    announceTaskTurn(binding)
  },
}

/** The task's current agent session: its conversation, where it runs, and who runs it. */
function taskSessionOf(storage: Storage, taskId: number): TaskSessionRef | null {
  const task = storage.taskGet(taskId)
  if (!task || task.executionChatId == null) return null
  const binding = storage.getScopedChat(task.executionChatId)
  if (!binding) return { chatId: task.executionChatId, workspaceId: task.workspaceId, agentId: null }
  return { chatId: binding.id, workspaceId: binding.workspaceId ?? null, agentId: binding.agentId }
}

/** A task turn the orchestrator started has settled: tell the user once, on the task. */
function announceTaskTurn(binding: ScopedChat): void {
  const startedAt = taskTurnStartedAt.get(binding.id)
  taskTurnStartedAt.delete(binding.id)
  const storage = _storage
  if (startedAt == null || !storage) return
  const task = storage.taskGet(Number(binding.scopeKey))
  // A session the task was handed away from speaks for nobody.
  if (!task || task.executionChatId !== binding.id || task.archivedAt != null) return
  // OperonSpec work announces its own gates; its tickets wait on reviewer agents.
  if (task.specStage != null || isReviewedTicket(storage, task.id)) return
  notifyTaskTurnFinished(
    storage,
    task,
    { chatId: binding.id, workspaceId: binding.workspaceId ?? null, agentId: binding.agentId },
    startedAt,
  )
}

// ---- Finish handler ----

/**
 * With unread pending for a channel binding, decide whether it warrants a new
 * turn: always for a human message, a bounded number of times when only other
 * agents spoke (the count is kept in the binding's metadata). Used at turn end
 * and by startup recovery.
 */
export function planChannelRewake(binding: ScopedChat): boolean {
  const storage = _storage
  if (!storage) return true
  const agentId = binding.agentId
  const stream = streamOfChat(storage, binding)
  if (!stream) return false
  const unread = unreadIn(storage, agentId, stream)
  const plan = planRewake(unread, getFollowUps(storage, binding.id))
  if (plan.kind === 'wake') {
    setFollowUps(storage, binding.id, plan.followUp)
    return true
  }
  if (plan.reason === 'nothing-new' && unread.length > 0) {
    // Only system notices are left — mark them read so they don't resurface.
    markReadIn(
      storage,
      agentId,
      stream,
      unread.filter((m) => m.senderType === 'system'),
    )
  }
  // follow-up-limit: leave the agent messages unread; the next human message
  // wakes the agent and check_messages shows them then.
  console.log(`[Orchestrator] planRewake: binding=${binding.id} skip (${plan.reason})`)
  return false
}

/**
 * Built-in channel ('app') platform adapter for the shared binding driver.
 * Unread is the channel's per-agent unread queue; re-wake resumes the channel
 * session; a tripped breaker posts a system message; idle emits agent_status.
 */
const channelAdapter: ChatPlatformAdapter = {
  scopeKinds: new Set(['app']),
  logTag: 'Orchestrator',
  buildInjectNotification: (binding) => buildStreamNotification(binding),
  startChat: async (binding) => {
    const storage = _storage
    if (!storage) throw new Error('Orchestrator not initialised')
    const name = storage.getChannel(Number(binding.scopeKey))?.name ?? binding.scopeKey
    // The wake-up prompt is the messages themselves: nothing to "go check" (and
    // announce in the channel) before the agent can answer them.
    const wake = collectWakeMessages(storage, binding, name)
    if (binding.firstStartedAt == null && wake.batch.ids.length < WAKE_MAX_MESSAGES) {
      const before = wake.batch.ids[0]
      wake.messages.earlier = storage
        .listMessages(Number(binding.scopeKey), {
          before,
          limit: WAKE_MAX_MESSAGES - wake.batch.ids.length,
        })
        .messages.filter((m) => !wake.batch.omitted.includes(m.id))
        .map((m) => formatChannelMessage(m, name, m.content.slice(0, WAKE_EXCERPT_MAX_CHARS)))
    }
    const followUp = getFollowUps(storage, binding.id)
    const prompt =
      followUp > 0
        ? buildPeerFollowUpPrompt(`#${name}`, wake.messages, followUp >= MAX_AGENT_FOLLOW_UPS)
        : buildWakeUpPrompt(`#${name}`, wake.messages)
    return startScopedChat(binding, prompt, null, false, wake.files, wake.batch)
  },
  getUnreadCount: (binding) => streamUnreadCount(binding),
  planRewake: (binding) => {
    // The turn is over; a pending peer nudge is judged here instead.
    cancelPeerNudge(binding.id)
    return planChannelRewake(binding)
  },
  onBreakerTrip: (binding, unreadCount) => postBreakerNotice(binding, unreadCount),
  onIdle: (binding) => {
    if (binding.projectId != null) {
      emitProjectEvent(binding.projectId, {
        type: 'agent_status',
        agentId: binding.agentId,
        projectId: binding.projectId,
        status: 'idle',
      })
    }
  },
}

// ---- Shared by the channel and thread adapters ----

function streamUnreadCount(binding: ScopedChat): number {
  const storage = _storage
  const stream = storage ? streamOfChat(storage, binding) : null
  return storage && stream ? unreadIn(storage, binding.agentId, stream).filter(canWake).length : 0
}

function buildStreamNotification(binding: ScopedChat): string {
  const storage = _storage
  const stream = storage ? streamOfChat(storage, binding) : null
  if (!storage || !stream) return ''
  const unread = unreadIn(storage, binding.agentId, stream).filter(canWake)
  if (!unread.length) return ''
  return `[System notification: ${unread.length} new message(s) in ${chatLocation(storage, stream)}${describeSenders(unread)}. Unread messages are available through check_messages.]`
}

function postBreakerNotice(binding: ScopedChat, unreadCount: number): void {
  const storage = _storage
  if (!storage) return
  const agentName = storage.getAgent(binding.agentId)?.name ?? `Agent ${binding.agentId}`
  postBindingNotice(
    storage,
    binding,
    `${agentName} failed to respond after ${MAX_IDLE_RETRIES} attempts ` +
      `(${unreadCount} unread). Likely a provider error — check the agent's model/provider configuration.`,
  )
}

/**
 * Thread sessions ('thread' bindings): the same turn loop as a channel session,
 * on the thread's stream. The first turn starts from the thread's root and the
 * channel messages before it.
 */
const threadAdapter: ChatPlatformAdapter = {
  scopeKinds: new Set(['thread']),
  logTag: 'Thread',
  buildInjectNotification: (binding) => buildStreamNotification(binding),
  startChat: async (binding) => {
    const storage = _storage
    if (!storage) throw new Error('Orchestrator not initialised')
    const stream = streamOfChat(storage, binding)
    if (stream?.kind !== 'thread') throw new Error(`binding ${binding.id} is not a thread session`)
    const turn = buildThreadTurnPrompt(storage, binding, stream)
    const chatId = await startScopedChat(binding, turn.prompt, binding.workspaceId, false, turn.files, turn.batch)
    return chatId
  },
  getUnreadCount: (binding) => streamUnreadCount(binding),
  planRewake: (binding) => {
    cancelPeerNudge(binding.id)
    return planChannelRewake(binding)
  },
  onBreakerTrip: (binding, unreadCount) => postBreakerNotice(binding, unreadCount),
  onIdle: (binding) => {
    if (binding.projectId != null) {
      emitProjectEvent(binding.projectId, {
        type: 'agent_status',
        agentId: binding.agentId,
        projectId: binding.projectId,
        status: 'idle',
      })
    }
    const storage = _storage
    if (storage) emitThreadUpdated(storage, Number(binding.scopeKey))
  },
}

/**
 * Called when an agent's chat stream ends (per binding). Thin wrapper over the
 * shared driver with the binding's adapter — kept so watchAgentChat can trigger
 * a finish by binding id without knowing about adapters.
 */
export async function handleScopedChatFinish(executionChatId: number): Promise<void> {
  if (!_storage) return
  // Task turns drain through here too; the channel adapter ignores task scope, so
  // without this a finished task binding stayed 'active' forever.
  const kind = _storage.getScopedChat(executionChatId)?.scopeKind
  const adapter = kind === 'task' ? taskFinishAdapter : kind === 'thread' ? threadAdapter : channelAdapter
  await driverHandleFinish(_storage, adapter, executionChatId)
}
