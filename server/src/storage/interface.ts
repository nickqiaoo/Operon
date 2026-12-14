import type { ChatSearchResult } from './chat-search.js'
import type { Activity, ActivityStatus, ActivitySummary, AssistantMessage, AssistantScheduleRun, AuditRecord } from '../../../shared/assistant.js'
import type { ChatConfigPatch, ChatHistoryEntry, ChatHistoryListItem, ChatMeta, CreateChatInput, PutChatMessageInput, PutChatMessageResult } from '../types/chat.js'
import type { CronjobExecutionHistoryItem, CronjobTask } from '../types/cronjob.js'
import type {
  AssistantTranscriptEntry,
  ChatExtractionCandidate,
  CreateMemoryMaintenanceRunInput,
  MemoryMaintenanceConfig,
  MemoryMaintenanceRun,
  UpdateMemoryMaintenanceRunInput,
} from '../types/memory-maintenance.js'
import type {
  CanvasWorkflow,
  CanvasWorkflowListItem,
  CanvasWorkflowRun,
  CreateCanvasWorkflowInput,
  UpdateCanvasWorkflowInput,
  NodeResult,
  NodeResultUpdate,
  CreateCanvasRunOptions,
} from '../types/canvas-workflow.js'
import type { Project, Workspace, CreateProjectInput, CreateWorkspaceInput } from '../types/project.js'
import type { CreateSpecRunInput, SpecRun, SpecStage, UpdateSpecRunInput } from '../types/spec.js'
import type {
  Agent,
  Channel,
  ChannelUnread,
  ChannelMember,
  ChannelMessage,
  ChannelThread,
  ChannelThreadStatus,
  CreateAgentInput,
  CreateChannelInput,
  CreateMessageInput,
  UpdateAgentInput,
} from '../types/channel.js'
import type {
  Task,
  TaskActivity,
  TaskActivityInput,
  TaskActor,
  TaskDetail,
  TaskLabel,
  TaskListItem,
  ListTasksQuery,
  CreateTaskLabelInput,
  CreateTaskInput as CreateProjectTaskInput,
  UpdateTaskInput as UpdateProjectTaskInput,
  TaskSurface,
  TaskSurfaceInput,
  TaskSurfaceKind,
  SurfacePending,
} from '../types/task.js'
import type {
  Notification,
  NotifyInput,
  ListNotificationsQuery,
  NotificationKind,
  UnreadCounts,
} from '../types/notification.js'
import type {
  AgentBinding,
  AgentMessageCursor,
  CursorStreamKind,
  ListBindingsQuery,
  UpdateAgentBindingInput,
  UpsertAgentBindingInput,
} from '../types/agent-binding.js'
import type {
  CreateMobilePairingInput,
  MobilePairingRow,
  MobilePairingStatus,
} from '../types/mobile.js'
import type {
  CreateIMMessageInput,
  CreateIMProviderInput,
  IMInsertResult,
  IMInteractiveChat,
  IMMessageRow,
  IMProviderRecord,
  IMSource,
  UpdateIMProviderInput,
  UpsertIMInteractiveChatInput,
} from '../types/im.js'

export interface StorageAdapter {
  get<T = unknown>(key: string): T | undefined
  set<T = unknown>(key: string, value: T): void
  delete(key: string): void
  getAll<T = unknown>(): T | undefined
  setAll<T = unknown>(data: T): void
  /** Return all keys, optionally filtered by prefix */
  keys(prefix?: string): string[]
}

export interface ListChatEntriesQuery {
  workspaceId?: number
  tp?: string
  /**
   * With `tp: 'chat'`: also the external agents a conversation on another
   * machine started here. They have no parent on this machine to list under,
   * so in this machine's tree they are rows of their own.
   */
  withRemoteAgents?: boolean
  /** Max rows to return. Omitted → every chat in the workspace (legacy behaviour). */
  limit?: number
  /** Rows to skip, for "load more" paging over the `updated_at DESC` order. */
  offset?: number
  /** Exclusive boundary for cursor paging, ordered by update time then chat ID. */
  before?: Pick<ChatHistoryListItem, 'updatedAt' | 'id'>
}

export interface ChatStorageAdapter {
  /** Chats matching a full-text query, one row per chat (see storage/chat-search.ts). */
  searchChats(query: string, limit?: number): ChatSearchResult[]
  getChatEntry(chatId: number): ChatHistoryEntry | undefined
  getVoiceCalls?(chatId: number): unknown[]
  /** Paginated message query — returns messages and hasMore flag */
  getChatMessages(chatId: number, opts?: { before?: number; limit?: number }): { messages: unknown[]; total: number; hasMore: boolean; nextCursor?: number } | undefined
  /** Lightweight metadata query — no messages loaded */
  getChatMeta(chatId: number): ChatMeta | undefined
  /** Create a chat row, with its first messages if any. Returns the new chat id. */
  createChat(input: CreateChatInput): number
  /** Add or replace one message by id (see `PutChatMessageInput`). Undefined when the chat does not exist. */
  putChatMessage(chatId: number, input: PutChatMessageInput): PutChatMessageResult | undefined
  /** Set chat-row fields without touching messages or `updated_at`. */
  updateChatConfig(chatId: number, patch: ChatConfigPatch): void
  deleteChatEntry(chatId: number): void
  listChatEntries(query?: ListChatEntriesQuery): ChatHistoryListItem[]
  /** Update only the session_id column */
  updateChatSessionId(chatId: number, sessionId: string): void
  /** The chat whose provider session is `sessionId`, if any (chats.session_id is unique per session). */
  findChatBySessionId(sessionId: string): (ChatMeta & { id: number }) | undefined
  /** Update only the metadata JSON column */
  updateChatMetadata(chatId: number, metadata: import('../types/chat.js').ChatMetadata): void
  // --- Workflow: one append-only event log + a rebuildable index (0038) ---
  /**
   * Append events atomically, in the given order. Returns the id of the last
   * row written — the cursor a live feed resumes from.
   */
  appendWorkflowEvents(rows: WorkflowEventInput[]): number
  /**
   * One run's events in log order. `sinceId` tails; `excludeKinds` skips the
   * high-volume `chunk` rows when only the run view is wanted.
   */
  readWorkflowEvents(runId: string, opts?: WorkflowEventQuery): WorkflowEventRow[]
  /** Events for several runs at once (the panel list folds all of them in one read). */
  readWorkflowEventsForRuns(runIds: string[], opts?: WorkflowEventQuery): WorkflowEventRow[]
  /** Global tail across every run — the panel's single live feed. */
  readWorkflowEventsSince(sinceId: number, opts?: { excludeKinds?: string[]; limit?: number }): WorkflowEventRow[]
  /** Highest event id written so far (0 when the log is empty). */
  lastWorkflowEventId(): number
  /** Upsert the derived index row for a run. */
  upsertWorkflowRunIndex(row: WorkflowRunIndexRow): void
  /** Recent runs, newest first — index only; the view is folded from events. */
  listWorkflowRunIndex(limit?: number): WorkflowRunIndexRow[]
  getWorkflowRunIndex(runId: string): WorkflowRunIndexRow | undefined
  /** Run ids still marked `running` — the startup sweep settles these as interrupted. */
  listRunningWorkflowRunIds(): string[]
}

/** An event on its way into the log. */
export interface WorkflowEventInput {
  runId: string
  ts: number
  kind: string
  /** JSON of the WorkflowEvent payload. */
  data: string
}

/** A persisted event row. */
export interface WorkflowEventRow extends WorkflowEventInput {
  id: number
}

export interface WorkflowEventQuery {
  sinceId?: number
  excludeKinds?: string[]
  kinds?: string[]
  limit?: number
}

/**
 * The derived run index (0038). Every column here is also recoverable from the
 * event log; this table exists so the panel can order and page without folding.
 */
export interface WorkflowRunIndexRow {
  runId: string
  chatId: number | null
  name: string
  status: string
  startedAt: number
  endedAt: number | null
}

export interface CronjobStorageAdapter {
  listCronjobs(): CronjobTask[]
  getCronjobById(id: number): CronjobTask | undefined
  upsertCronjob(job: CronjobTask): void
  deleteCronjobById(id: number): boolean
  listCronjobRuns(jobId: number): CronjobExecutionHistoryItem[]
  addCronjobRun(entry: CronjobExecutionHistoryItem): void
}

export interface ChatMessageRow {
  messageIndex: number
  payload: unknown
}

export interface MemoryMaintenanceStorageAdapter {
  getMemoryMaintenanceConfig(): MemoryMaintenanceConfig
  updateMemoryMaintenanceConfig(updates: Partial<Omit<MemoryMaintenanceConfig, 'updatedAt'>>): MemoryMaintenanceConfig
  listMemoryMaintenanceCandidates(opts: {
    olderThanMs: number
    newerThanMs?: number
    limit: number
    /** Evaluation: exactly these chats, regardless of activity window and watermark. */
    chatIds?: number[]
  }): ChatExtractionCandidate[]
  getChatMessagesWithIndex(chatId: number, opts: { afterIndex: number | null; limit?: number }): ChatMessageRow[]
  setChatLastExtractedMessageIndex(chatId: number, messageIndex: number): void
  /** The personal assistant's thread and finished tasks with `after < at <= before`, oldest first. */
  listAssistantTranscript(opts: { after: number; before: number; limit: number }): AssistantTranscriptEntry[]
  /** How far the assistant's thread has been extracted (an `at`), or null if never. */
  getAssistantExtractedUntil(): number | null
  setAssistantExtractedUntil(at: number): void
  createMemoryMaintenanceRun(input: CreateMemoryMaintenanceRunInput): MemoryMaintenanceRun
  updateMemoryMaintenanceRun(id: number, updates: UpdateMemoryMaintenanceRunInput): void
  listMemoryMaintenanceRuns(limit?: number): MemoryMaintenanceRun[]
  /** Close runs left `running` by a server that stopped mid-run; returns how many. */
  abortInterruptedMemoryMaintenanceRuns(): number
}

export interface CheckpointRecord {
  /** Snapshot taken before the turn ran — the rewind target and diff base. */
  snapshotId: string
  /**
   * Snapshot taken once the turn finished, closing the turn's diff interval.
   * Undefined for rows written before the end-snapshot migration and for turns
   * whose end capture failed (e.g. the process died mid-turn).
   */
  endSnapshotId?: string
  /**
   * Another chat wrote to the same workspace while this turn ran, so the
   * [start, end] interval may contain changes this chat did not make. Rewind
   * asks before reverting those files instead of claiming them.
   */
  overlapped?: boolean
  createdAt: number
}

export interface CheckpointStorageAdapter {
  saveCheckpoint(chatId: number, messageUid: string, entry: CheckpointRecord): void
  /** Attach the closing snapshot and overlap verdict, leaving the rest intact. */
  setCheckpointEnd(chatId: number, messageUid: string, endSnapshotId: string, overlapped?: boolean): void
  getCheckpoint(chatId: number, messageUid: string): CheckpointRecord | undefined
  listCheckpoints(chatId: number): Record<string, CheckpointRecord>
  removeCheckpoints(chatId: number): void
  /**
   * Keep only the most recent `keep` checkpoints for a chat; delete the rest.
   * Returns the message uids of the deleted (evicted) checkpoints.
   */
  pruneCheckpoints(chatId: number, keep: number): string[]
}

export interface CanvasWorkflowStorageAdapter {
  // Workflow CRUD
  createCanvasWorkflow(input: CreateCanvasWorkflowInput): CanvasWorkflow
  getCanvasWorkflow(id: number): CanvasWorkflow | null
  /** Returns each workflow with its last run folded in — see CanvasWorkflowListItem. */
  listCanvasWorkflows(workspaceId?: number): CanvasWorkflowListItem[]
  updateCanvasWorkflow(id: number, updates: UpdateCanvasWorkflowInput): void
  deleteCanvasWorkflow(id: number): void

  // Run Management
  createCanvasRun(workflowId: number, options?: CreateCanvasRunOptions): number
  updateCanvasRunStatus(runId: number, status: 'success' | 'error', data?: { outputs?: Record<string, string>; error?: string }): void
  getCanvasRun(runId: number): CanvasWorkflowRun | null
  /** Top-level runs only (no parent); group / sub-workflow bodies come via listCanvasChildRuns. */
  listCanvasRuns(workflowId: number, limit?: number): CanvasWorkflowRun[]
  listRecentCanvasRuns(limit: number): Array<Pick<CanvasWorkflowRun, 'id' | 'workflowId' | 'startedAt' | 'status'>>
  listCanvasChildRuns(parentRunId: number): CanvasWorkflowRun[]

  // Node Results
  updateCanvasNodeResult(runId: number, nodeId: string, result: NodeResultUpdate): void
  getCanvasNodeResults(runId: number): NodeResult[]
}

export interface ProjectStorageAdapter {
  // Projects
  createProject(input: CreateProjectInput): Project
  importProjectWorkspace(project: CreateProjectInput, workspace: CreateWorkspaceInput): { project: Project; workspace: Workspace }
  getProject(id: number): Project | null
  /** Pinned first (in the order they were pinned), then the rest newest first. */
  listProjects(): Project[]
  deleteProject(id: number): void
  /** Pin to / unpin from the top of the list. Null when there is no such project. */
  setProjectPinned(id: number, pinned: boolean): Project | null

  // Workspaces
  createWorkspace(projectId: number, input: CreateWorkspaceInput): Workspace
  getWorkspace(id: number): Workspace | null
  /** The workspace checked out at `worktreePath` (trailing slashes ignored). */
  getWorkspaceByPath(worktreePath: string): Workspace | null
  listWorkspaces(projectId: number): Workspace[]
  /**
   * Swap a generated name (and the branch it was renamed to) in for a
   * placeholder. False when the workspace is gone or no longer a placeholder.
   */
  replacePlaceholderWorkspaceName(id: number, name: string, branchName: string): boolean
  deleteWorkspace(id: number): void
  /** File a workspace under the conversation that dispatched work into it (it then stays out of the top of the tree). */
  setWorkspaceOriginChat(id: number, chatId: number): void
}

export interface ChannelStorageAdapter {
  // Agent CRUD
  createAgent(input: CreateAgentInput): Agent
  getAgent(id: number): Agent | null
  getAgentByName(name: string): Agent | null
  listAgents(): Agent[]
  updateAgent(id: number, updates: UpdateAgentInput): void
  deleteAgent(id: number): void

  // Channel CRUD
  createChannel(input: CreateChannelInput): Channel
  getChannel(id: number): Channel | null
  /** Omit projectId for every project's channels (the global Channels view). */
  listChannels(projectId?: number): Channel[]
  deleteChannel(id: number): void

  // Members
  addMember(channelId: number, agentId: number): ChannelMember
  removeMember(channelId: number, agentId: number): void
  listMembers(channelId: number): ChannelMember[]

  // Messages
  createMessage(input: CreateMessageInput): ChannelMessage
  listMessages(channelId: number, opts?: { before?: number; limit?: number }): { messages: ChannelMessage[]; hasMore: boolean }
  listThreadReplies(threadRootId: number): ChannelMessage[]
  getChannelMessage(id: number): ChannelMessage | null

  // Threads (one row per thread; keyed by its root message)
  getThread(rootMessageId: number): ChannelThread | null
  /** Most recently active first. */
  listThreads(channelId: number, opts?: { limit?: number }): ChannelThread[]
  /** Create the thread row if it does not exist yet (owner as given); returns the row either way. */
  ensureThread(input: {
    rootMessageId: number
    channelId: number
    ownerAgentId: number | null
    createdByType: 'human' | 'agent'
    createdById?: number | null
  }): ChannelThread
  /**
   * Give an ownerless thread an owner. Returns the row after the attempt — its
   * owner is someone else when the thread was already taken.
   */
  claimThread(rootMessageId: number, agentId: number): ChannelThread | null
  updateThread(rootMessageId: number, updates: { status?: ChannelThreadStatus; summary?: string; ownerAgentId?: number | null }): ChannelThread | null
  /** An agent left the channel: the threads it owned there go back to nobody. */
  releaseThreadsOwnedBy(channelId: number, agentId: number): void

  // Unread (cursors live in agent_message_cursors via AgentBindingStorageAdapter).
  // Both leave out the session's own messages: the ones its binding posted (and,
  // for older rows without a binding, the ones the agent posted).
  /**
   * The channel session's stream: main-channel messages, plus replies in threads
   * nobody owns yet (whoever takes such a thread claims it with open_thread).
   */
  getUnreadChannelMessages(agentId: number, channelId: number): ChannelMessage[]
  /** A thread session's stream: the replies in that one thread. */
  getUnreadThreadMessages(agentId: number, rootMessageId: number): ChannelMessage[]

  // The person's unread (cursors on channels / root messages). Only agents'
  // messages count; every count stops at UNREAD_CAP.
  /** Every channel with something unread, in the main timeline or a thread. */
  listChannelUnread(): ChannelUnread[]
  /** One channel's entry, or null when the channel is gone. */
  getChannelUnread(channelId: number): ChannelUnread | null
  /** Move the channel's cursor to `upTo` (default: its latest message); never backwards. */
  markChannelRead(channelId: number, upTo?: number): void
  /** Move a thread's cursor (on its root message) to `upTo` (default: its latest reply); never backwards. */
  markThreadRead(rootMessageId: number, upTo?: number): void
}

export type TaskChangeListener = (before: Task, after: Task) => void

/**
 * Project-level first-class tasks ("local Linear"). These are the only current
 * task APIs.
 */
export interface TaskStorageAdapter {
  taskCreate(input: CreateProjectTaskInput): Task
  taskGet(id: number): Task | null
  taskGetByNumber(projectId: number, number: number): Task | null
  /** Reverse of `tasks.workspace_id` — the task that owns a dispatched worktree. */
  taskGetByWorkspace(workspaceId: number): Task | null
  taskList(query: ListTasksQuery): TaskListItem[]
  taskDetail(id: number): TaskDetail | null
  taskUpdate(id: number, updates: UpdateProjectTaskInput, actor?: TaskActor): Task | null
  /**
   * Swap a generated title in for the placeholder, only while the title is
   * still that placeholder and still `auto`. False when someone edited it meanwhile.
   */
  taskReplaceAutoTitle(id: number, placeholder: string, title: string): boolean
  /** Archive a task and its descendants, or restore only this task. Logs each change. */
  taskSetArchived(id: number, archived: boolean, actor?: TaskActor): Task | null
  /**
   * Called after every committed task write (`taskUpdate`, `taskSetArchived`) with the
   * task before and after it. The one place every path that moves a task passes
   * through — the board, agents, Linear — so lifecycle side effects hang here.
   */
  onTaskChange(listener: TaskChangeListener): () => void

  // Activity feed (events + comments)
  taskAppendActivity(taskId: number, entry: TaskActivityInput): TaskActivity
  taskListActivity(taskId: number): TaskActivity[]
  taskGetActivity(taskId: number, activityId: number): TaskActivity | null
  /** Replace an activity row's meta (a sub-task proposal records its outcome there). */
  taskUpdateActivityMeta(taskId: number, activityId: number, meta: Record<string, unknown> | null): TaskActivity | null

  // External surfaces (Linear issue / session, GitHub PR — design.md §7)
  taskSurfaceList(taskId: number): TaskSurface[]
  taskSurfaceFind(kind: TaskSurfaceKind, externalId: string): TaskSurface | null
  /** Upsert by (kind, externalId); re-homes the row if the task differs. */
  taskSurfaceUpsert(input: TaskSurfaceInput): TaskSurface
  taskSurfaceDelete(id: number): void
  surfacePendingUpsert(entry: SurfacePending): void
  surfacePendingGet(approvalId: string): SurfacePending | null
  surfacePendingListByTask(taskId: number): SurfacePending[]
  surfacePendingDelete(approvalId: string): void
  surfacePendingDeleteByChat(chatId: number): void
  /** True the first time a delivery id is seen. */
  surfaceDeliveryMark(deliveryId: string): boolean

  // Labels
  taskListLabelDefs(projectId?: number): TaskLabel[]
  taskCreateLabelDef(input: CreateTaskLabelInput): TaskLabel
  taskGetLabels(taskId: number): TaskLabel[]

  taskListChildren(parentTaskId: number): Task[]

  // OperonSpec runs and document snapshots (one run per spec parent task)
  specArtifactsRead(taskId: number): Record<string, string>
  specArtifactsWrite(taskId: number, files: Record<string, string | null>): void
  specRunGet(taskId: number): SpecRun | null
  specRunCreate(input: CreateSpecRunInput): SpecRun
  specRunUpdate(taskId: number, updates: UpdateSpecRunInput): SpecRun | null
  /** Runs whose stage is one of `stages`. */
  specRunList(stages: readonly SpecStage[]): SpecRun[]
}

/**
 * User notification inbox — a cross-project attention feed. `notificationUpsert`
 * coalesces by `sourceKey` (one live row per chat/task) and re-unreads on a new
 * event; markRead accepts ids, source keys, or 'all'; archive accepts ids or
 * 'all'. See
 * the notification inbox.
 */
export interface NotificationStorageAdapter {
  notificationUpsert(input: NotifyInput): Notification
  notificationGet(id: number): Notification | null
  notificationList(query: ListNotificationsQuery): Notification[]
  /** Mark read; returns the ids that actually transitioned unread→read. */
  notificationMarkRead(ids: number[] | 'all'): number[]
  /** Mark the live row for `sourceKey` read. `kind` optionally protects a
   *  lifecycle-specific transition from consuming a newer row for that source. */
  notificationMarkReadBySource(sourceKey: string, kind?: NotificationKind): number[]
  /**
   * A chat's "waiting on you" row stops asking: its severity drops to info, so it
   * leaves the inbox's Needs-you view and stays in its history. `markRead` also
   * reads it (the user answered); a turn that merely ended leaves that alone.
   * `sourceKey` null settles every one — after a restart nothing is pending.
   * Returns the ids that changed.
   */
  notificationSettleNeedsInput(sourceKey: string | null, options: { markRead: boolean }): number[]
  /** Mark every live row whose source key starts with `prefix` read (e.g. all of `assistant:*`). */
  notificationMarkReadBySourcePrefix(prefix: string): number[]
  /** Archive (dismiss); returns the ids that actually transitioned. */
  notificationArchive(ids: number[] | 'all'): number[]
  notificationUnreadCounts(): UnreadCounts
  /** Delete rows read or dismissed before `before` (ms); returns how many. */
  notificationPrune(before: number): number
}

/** Which of the assistant's tasks to page through (`assistantTaskPage`). */
export interface AssistantTaskQuery {
  /** Only these statuses; all when left out. */
  statuses?: readonly ActivityStatus[]
  /** `task`: a worker's; `coding`: a coding agent in a workspace. Both when left out. */
  kind?: 'task' | 'coding'
  offset: number
  limit: number
}

/** The personal assistant's single thread and the workers it ran (docs/assistant/design.md). */
export interface AssistantStorageAdapter {
  /** Insert, or update the message with the same id. */
  assistantMessageUpsert(message: AssistantMessage): void
  /** Newest `limit` messages created before `before` (ms, exclusive), returned oldest first. */
  assistantMessageList(options: { limit: number; before?: number }): AssistantMessage[]
  assistantActivityUpsert(activity: Activity): void
  assistantActivityGet(id: string): Activity | null
  /** Newest first. */
  assistantActivityList(limit: number): Activity[]
  /**
   * Without steps or report, newest first: the newest `limit`, or those with these ids plus
   * (`live`) every one still running or waiting.
   */
  assistantActivitySummaries(query: { limit: number } | { ids: readonly string[]; live: boolean }): ActivitySummary[]
  /**
   * One page of the workers' tasks and coding agents (not the main agent's own turns), newest
   * first, without steps or report; `total` counts every one matching the filter.
   */
  assistantTaskPage(query: AssistantTaskQuery): { items: ActivitySummary[]; total: number }
  assistantAuditInsert(record: AuditRecord): void
  /** Newest first. */
  assistantAuditList(limit: number): AuditRecord[]
  assistantRunInsert(run: AssistantScheduleRun): void
  /** Newest first. */
  assistantRunList(scheduleId: number, limit: number): AssistantScheduleRun[]
  assistantRunDeleteFor(scheduleId: number): void
}

export interface IMStorageAdapter {
  // Providers
  createIMProvider(input: CreateIMProviderInput): IMProviderRecord
  getIMProvider(id: number): IMProviderRecord | null
  getIMProviderByInstance(source: IMSource, instanceId: string): IMProviderRecord | null
  listIMProviders(filter?: { source?: IMSource; enabled?: boolean }): IMProviderRecord[]
  updateIMProvider(id: number, updates: UpdateIMProviderInput): void
  deleteIMProvider(id: number): void

  // Messages (im_messages table — IM-only inbox; binding/cursor moved to AgentBindingStorageAdapter)
  //
  // Per-recipient model: each row is owned by exactly one recipient agent
  // (the agent whose mate bot delivered the webhook). Two bots in the same
  // group produce two rows, one per agent. Reads filter by recipient.
  insertIMMessage(input: CreateIMMessageInput): IMInsertResult
  getIMMessage(id: number): IMMessageRow | null
  /**
   * Look up by the native (per-bot) message id within a recipient agent's
   * inbox. Telegram's source_ts is per-bot so the recipient must be specified.
   */
  getIMMessageByNativeTs(
    recipientAgentId: number,
    source: IMSource,
    sourceChannel: string,
    sourceTs: string,
  ): IMMessageRow | null
  listIMMessages(
    source: IMSource,
    sourceChannel: string,
    opts?: { afterId?: number; beforeId?: number; limit?: number; recipientAgentId?: number }
  ): IMMessageRow[]
  /** Unread im_messages for an agent in a specific (source, channel). Reads cursor from agent_message_cursors. */
  getUnreadIMMessages(
    agentId: number,
    source: IMSource,
    sourceChannel: string,
    limit?: number
  ): IMMessageRow[]

  // Interactive chat routing (replaces the legacy `gateway` table)
  upsertIMInteractiveChat(input: UpsertIMInteractiveChatInput): IMInteractiveChat
  getIMInteractiveChat(source: IMSource, externalId: string): IMInteractiveChat | null
  getIMInteractiveChatByChatId(chatId: number): IMInteractiveChat | null
  deleteIMInteractiveChat(source: IMSource, externalId: string): void
  listIMInteractiveChatsBySource(source: IMSource): IMInteractiveChat[]
}

// ============================================================
// Unified agent binding + cursor + inbox storage
// ============================================================

export interface AgentBindingStorageAdapter {
  // Bindings
  upsertBinding(input: UpsertAgentBindingInput): AgentBinding
  updateBinding(id: number, updates: UpdateAgentBindingInput): void
  deleteBinding(id: number): void
  getBinding(id: number): AgentBinding | null
  /** Find a binding by its scope identity (e.g. lookup mate binding by source_channel+agent). */
  getBindingByScope(
    scopeKind: AgentBinding['scopeKind'],
    scopeKey: string,
    agentId: number,
  ): AgentBinding | null
  /** Reverse lookup by chat id (used by orchestrators on stream end). */
  getBindingByActiveChatId(chatId: number): AgentBinding | null
  /** List bindings matching the query. Indexes cover (agent, status), (project, kind, status), (im_provider). */
  listBindings(query: ListBindingsQuery): AgentBinding[]
  /** Convenience: all bindings on a given scope (e.g. all agents on slack:C123). */
  listBindingsForScope(scopeKind: AgentBinding['scopeKind'], scopeKey: string): AgentBinding[]

  // Cursors (unified across channel / mate streams)
  getCursor(agentId: number, streamKind: CursorStreamKind, streamKey: string): AgentMessageCursor | null
  upsertCursor(
    agentId: number,
    streamKind: CursorStreamKind,
    streamKey: string,
    lastReadId: number,
  ): void
}

export interface MachinePeerRow {
  id: number
  nodeId: string
  publicKey: Uint8Array
  fingerprint: string
  label: string | null
  status: 'trusted' | 'revoked'
  source: 'paired' | 'introduced'
  introducedBy: string | null
  changedAt: number
  createdAt: number
  lastSeenAt: number | null
}

export type MachinePeerWrite = Omit<MachinePeerRow, 'id' | 'createdAt' | 'lastSeenAt'>

/** The account's other machines this one trusts (machine_peers). */
export interface MachinePeerStorageAdapter {
  getMachinePeer(nodeId: string): MachinePeerRow | null
  /** Trusted and revoked alike, newest change first. */
  listMachinePeers(): MachinePeerRow[]
  upsertMachinePeer(input: MachinePeerWrite): MachinePeerRow
  touchMachinePeer(nodeId: string, ts: number): void
}

export interface MobilePairingStorageAdapter {
  insertMobilePairing(input: CreateMobilePairingInput): MobilePairingRow
  getMobilePairingByNonce(pairingNonce: string): MobilePairingRow | null
  getMobilePairingByDevice(desktopId: string, mobileDeviceId: string): MobilePairingRow | null
  listMobilePairings(desktopId: string): MobilePairingRow[]
  confirmMobilePairing(pairingNonce: string, confirmedAt: number): MobilePairingRow | null
  setMobilePairingStatus(id: number, status: MobilePairingStatus, ts: number): void
  touchMobilePairingLastSeen(desktopId: string, mobileDeviceId: string, ts: number): void
}
