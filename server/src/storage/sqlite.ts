import {
  isResetCommand,
  mentionedMembers,
  ensureChannelSession,
  ensureThreadChat,
  wakeTargets,
} from '../services/channel/stream-targets.js'
import { isBotAvatarId } from '../../../shared/bot-avatars.js'
import { AgentInbox } from './agent-inbox.js'
import { CoordinatorStore, CoordinatorError } from './coordinators.js'
import {
  CHAT_SEARCH_VERSION,
  INDEXED_PART_TYPES,
  SEARCH_FIELDS_SQL,
  searchChats,
  toSearchText,
  type ChatSearchResult,
} from './chat-search.js'
import { broadcastTask } from '../services/task-events.js'
import { emitChannelEvent, emitProjectTreeEvent, workingAgentIds } from '../services/channel-bus.js'
import fs from 'fs'
import { dirname, resolve } from 'node:path'
import Database from 'better-sqlite3'
import type {
  ChatConfigPatch,
  ChatHistoryEntry,
  ChatHistoryListItem,
  ChatMessageHead,
  ChatMeta,
  ChatMetadata,
  ChatType,
  CreateChatInput,
  PutChatMessageInput,
  PutChatMessageResult,
} from '../types/chat.js'
import type { CronjobExecutionHistoryItem, CronjobRunResult, CronjobSchedule, CronjobTask } from '../types/cronjob.js'
import type {
  ScopedChatStorageAdapter,
  CanvasWorkflowStorageAdapter,
  ChannelStorageAdapter,
  ChatStorageAdapter,
  CheckpointRecord,
  TurnFileChangeRecord,
  CheckpointStorageAdapter,
  CronjobStorageAdapter,
  IMStorageAdapter,
  ListChatEntriesQuery,
  MemoryMaintenanceStorageAdapter,
  MobilePairingStorageAdapter,
  MachinePeerStorageAdapter,
  MachinePeerRow,
  MachinePeerWrite,
  ProjectStorageAdapter,
  StorageAdapter,
  TaskStorageAdapter,
  TaskChangeListener,
  NotificationStorageAdapter,
} from './interface.js'
import type {
  ScopedChat,
  ChatScopeKind,
  ScopedChatStatus,
  ListScopedChatsQuery,
  UpdateScopedChatInput,
  UpsertScopedChatInput,
} from '../types/scoped-chat.js'
import type { CreateMobilePairingInput, MobilePairingRow, MobilePairingStatus } from '../types/mobile.js'
import type {
  ChatExtractionCandidate,
  CreateMemoryMaintenanceRunInput,
  MemoryMaintenanceConfig,
  MemoryMaintenanceRun,
  UpdateMemoryMaintenanceRunInput,
} from '../types/memory-maintenance.js'
import type {
  CreateIMProviderInput,
  IMInteractiveChat,
  IMMessageRow,
  IMProviderRecord,
  IMSenderKind,
  IMSource,
  UpdateIMProviderInput,
  UpsertIMInteractiveChatInput,
} from '../types/im.js'
import type {
  CanvasWorkflow,
  CanvasWorkflowLastRun,
  CanvasWorkflowListItem,
  CanvasWorkflowRun,
  CreateCanvasRunOptions,
  CreateCanvasWorkflowInput,
  NodeResult,
  NodeResultUpdate,
  UpdateCanvasWorkflowInput,
} from '../types/canvas-workflow.js'
import type {
  Project,
  Workspace,
  CreateProjectInput,
  CreateWorkspaceInput,
  WorkspaceNameSource,
} from '../types/project.js'
import type {
  Agent,
  Channel,
  ChannelMember,
  ChannelMessage,
  ChannelAttachment,
  ChannelThread,
  ChannelThreadStatus,
  ChannelUnread,
  CreateAgentInput,
  CreateChannelInput,
  CreateMessageInput,
  MessageSenderType,
  UpdateAgentInput,
} from '../types/channel.js'
import { UNREAD_CAP } from '../types/channel.js'
import type {
  Task,
  TaskActivity,
  TaskActivityInput,
  TaskActor,
  TaskAttachment,
  TaskDetail,
  TaskPullRequest,
  TaskLabel,
  TaskListItem,
  TaskPriority,
  TaskStatus as ProjectTaskStatus,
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
  NotificationSeverity,
  UnreadCounts,
} from '../types/notification.js'
import { runMigrations } from './migrate.js'
import {
  isSpecStage,
  type CreateSpecRunInput,
  type SpecRun,
  type SpecRunConfig,
  type SpecProgress,
  type SpecRuling,
  type SpecStage,
  type SpecSwitchProposal,
  type SpecTicketBuild,
  type SpecTicketState,
  type UpdateSpecRunInput,
} from '../types/spec.js'

/**
 * A task row plus the stage of its spec run, if it has one. Every query that
 * hands a task to the board or the detail page selects through this, so a spec
 * parent always arrives knowing where it stands (`specStage`).
 */
const TASK_COLUMNS =
  't.*, (SELECT sr.stage FROM spec_runs sr WHERE sr.task_id = t.id) AS spec_stage' +
  // A spec parent's build, counted for its card; a ticket's own place in its parent's build.
  ', (SELECT json_array(' +
  "(SELECT count(*) FROM json_each(sr.build) WHERE json_extract(value, '$.state') = 'merged'), " +
  'json_array_length(sr.build), ' +
  "(SELECT count(*) FROM json_each(sr.build) WHERE json_extract(value, '$.state') = 'blocked')" +
  ') FROM spec_runs sr WHERE sr.task_id = t.id AND json_array_length(sr.build) > 0) AS spec_progress' +
  ", (SELECT json_extract(b.value, '$.state') FROM spec_runs sr, json_each(sr.build) b " +
  "WHERE sr.task_id = t.parent_task_id AND json_extract(b.value, '$.taskId') = t.id) AS ticket_state" +
  // The latest pull request opened for it, so a card can link to it without the detail.
  ", (SELECT json_object('externalId', ps.external_id, 'url', ps.url, 'meta', json(COALESCE(ps.meta, '{}'))) " +
  "FROM task_surfaces ps WHERE ps.task_id = t.id AND ps.kind = 'github_pr' " +
  'ORDER BY ps.created_at DESC, ps.id DESC LIMIT 1) AS pull_request'

function parsePullRequest(raw: unknown): TaskPullRequest | null {
  if (typeof raw !== 'string') return null
  try {
    const row = JSON.parse(raw) as { externalId?: unknown; url?: unknown; meta?: Record<string, unknown> | null }
    const meta = row.meta ?? {}
    // external_id is owner/name#number; meta.number is set when the PR was opened.
    const number = Number(meta.number ?? String(row.externalId ?? '').split('#')[1])
    if (!Number.isFinite(number) || number <= 0) return null
    return {
      number,
      url: typeof row.url === 'string' ? row.url : null,
      state: meta.merged === true ? 'merged' : meta.state === 'closed' ? 'closed' : 'open',
    }
  } catch {
    return null
  }
}

function parseTaskAttachments(raw: unknown): TaskAttachment[] {
  if (typeof raw !== 'string') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as TaskAttachment[]) : []
  } catch {
    return []
  }
}

function specProgressOf(raw: unknown): SpecProgress | null {
  if (typeof raw !== 'string') return null
  const [merged, total, blocked] = JSON.parse(raw) as number[]
  return { merged, total, blocked }
}

const TICKET_STATES: readonly SpecTicketState[] = ['waiting', 'building', 'reviewing', 'merged', 'blocked']
function isTicketState(value: unknown): value is SpecTicketState {
  return typeof value === 'string' && (TICKET_STATES as readonly string[]).includes(value)
}

interface ChatRow {
  id: number
  actor_agent_id: number | null
  tp: string
  title: string
  workspace_id: number | null
  model: string | null
  provider_id: string | null
  session_id: string | null
  thinking_level: string | null
  updated_at: number
  metadata: string | null
}

/** Channel sessions have an actor column. A locally delegated Bot thread has a binding instead. */
function chatIdentity(row: ChatRow) {
  const metadata: ChatMetadata | undefined = row.metadata ? JSON.parse(row.metadata) : undefined
  const binding = metadata?.externalAgent
  return {
    metadata,
    botId: row.actor_agent_id ?? (binding?.remoteParent ? undefined : binding?.botId),
  }
}

/** A `chat_messages` row: the message minus its parts (see migration 0022). */
interface MessageHeadRow {
  id: number
  message_index?: number
  head: string
}

function prepareChatStatements(db: Database.Database) {
  return {
    selectChatId: db.prepare('SELECT id FROM chats WHERE id = ?'),
    insertChat: db.prepare(`
      INSERT INTO chats (tp, title, workspace_id, model, provider_id, session_id, thinking_level, updated_at, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateConfig: db.prepare(`
      UPDATE chats SET
        tp = COALESCE(@tp, tp),
        title = COALESCE(@title, title),
        workspace_id = COALESCE(@workspaceId, workspace_id),
        model = COALESCE(@model, model),
        provider_id = COALESCE(@providerId, provider_id),
        session_id = COALESCE(@sessionId, session_id),
        thinking_level = COALESCE(@thinkingLevel, thinking_level),
        updated_at = COALESCE(@updatedAt, updated_at)
      WHERE id = @id
    `),
    selectMessage: db.prepare('SELECT id FROM chat_messages WHERE chat_id = ? AND uid = ?'),
    selectLastMessage: db.prepare(
      'SELECT id, uid, message_index FROM chat_messages WHERE chat_id = ? ORDER BY message_index DESC LIMIT 1',
    ),
    insertMessage: db.prepare('INSERT INTO chat_messages (chat_id, uid, message_index, head) VALUES (?, ?, ?, ?)'),
    deleteMessage: db.prepare('DELETE FROM chat_messages WHERE id = ?'),
    updateHead: db.prepare('UPDATE chat_messages SET head = ? WHERE id = ?'),
    moveMessage: db.prepare('UPDATE chat_messages SET message_index = ? WHERE id = ?'),
    upsertPart: db.prepare(`
      INSERT INTO chat_message_parts (message_id, idx, payload) VALUES (?, ?, ?)
      ON CONFLICT (message_id, idx) DO UPDATE SET payload = excluded.payload RETURNING id
    `),
    deleteIndex: db.prepare('DELETE FROM chat_search WHERE rowid=?'),
    insertIndex: db.prepare(
      'INSERT OR REPLACE INTO chat_search(rowid,text,chat_id,message_id,role,kind) VALUES (?,?,?,?,?,?)',
    ),
    truncateIndex: db.prepare(
      'DELETE FROM chat_search WHERE rowid IN (SELECT id FROM chat_message_parts WHERE message_id=? AND idx>=?)',
    ),
    deletePartsFrom: db.prepare('DELETE FROM chat_message_parts WHERE message_id = ? AND idx >= ?'),
  }
}

type ChatStatements = ReturnType<typeof prepareChatStatements>

interface CronjobRow {
  id: number
  name: string
  enabled: number
  task_type: string
  coordinator_chat_id: number | null
  canvas_workflow_id: number | null
  workspace_id: number | null
  provider_id: string
  model_id: string | null
  mode_id: string | null
  thinking_level: string | null
  prompt: string
  schedule_type: string
  schedule_time: string | null
  schedule_days: string | null
  schedule_minutes: number | null
  schedule_end_time: string | null
  created_at: number
  updated_at: number
  last_run_at: number | null
  next_run_at: number | null
  last_result_status: string | null
  last_result_output: string | null
  last_result_error: string | null
  last_result_finished_at: number | null
  last_result_duration_ms: number | null
}

interface CronjobRunRow {
  id: number
  chat_id: number | null
  cronjob_id: number
  timestamp: number
  title: string
  status: string
  provider_id: string | null
  model: string | null
}

interface TurnFileChangeRow {
  path: string
  before_blob: string | null
  before_mode: string | null
  after_blob: string | null
  after_mode: string | null
  doubt: 'concurrent' | 'background' | null
  source: 'tool' | 'rewind'
}

interface CheckpointRow {
  message_uid: string
  snapshot_id: string
  end_snapshot_id: string | null
  overlapped: number | null
  tracked: number | null
  created_at: number
}

interface CronjobScheduleSqlValue {
  type: 'daily'
  time: string
  days: string
  intervalMinutes: number | null
  endTime: string | null
}

interface SqliteStorageOptions {
  migrationsDir?: string
}

/** Raw `workflow_events` row shape (see 0038_workflow_event_log). */
interface WorkflowEventDbRow {
  id: number
  run_id: string
  ts: number
  kind: string
  data: string
}

/** Raw `workflow_run_index` row shape — derived, rebuildable from the log. */
interface WorkflowRunIndexDbRow {
  run_id: string
  chat_id: number | null
  name: string
  status: string
  started_at: number
  ended_at: number | null
}

export class SqliteStorage
  implements
    StorageAdapter,
    ChatStorageAdapter,
    CronjobStorageAdapter,
    CheckpointStorageAdapter,
    CanvasWorkflowStorageAdapter,
    ProjectStorageAdapter,
    ChannelStorageAdapter,
    TaskStorageAdapter,
    NotificationStorageAdapter,
    IMStorageAdapter,
    ScopedChatStorageAdapter,
    MemoryMaintenanceStorageAdapter,
    MobilePairingStorageAdapter,
    MachinePeerStorageAdapter
{
  readonly coordinators: CoordinatorStore
  private db: Database.Database
  private readonly taskChangeListeners = new Set<TaskChangeListener>()

  constructor(dbPath: string, options: SqliteStorageOptions = {}) {
    fs.mkdirSync(dirname(dbPath), { recursive: true })

    this.db = new Database(dbPath)

    // Performance pragmas
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = NORMAL')

    runMigrations(this.db, {
      migrationsDir: options.migrationsDir,
    })

    new AgentInbox(this.db).recover('stream')
    this.coordinators = new CoordinatorStore(this.db, this)
    this.discardStaleSideChats()
    if (this.get('chat_search_version') !== CHAT_SEARCH_VERSION) this.rebuildChatSearch()

    // The db holds provider API keys and IM bot tokens; keep it out of reach
    // of other OS users. After migrations so the WAL/SHM side files (created
    // on first write, with the process umask — typically 644) exist too.
    for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        fs.chmodSync(p, 0o600)
      } catch {
        // side file not created yet — the next startup tightens it
      }
    }
  }

  /**
   * Drop every side chat left over from a previous run.
   *
   * A side chat is a branch of another conversation held in the agent's memory:
   * its forked thread is ephemeral (never written to disk) and the tab that owns
   * it is not persisted either. So a side chat cannot survive a restart by
   * construction, and any row still here at startup is unreachable — no listing
   * shows side chats, and nothing else can navigate to one. Clearing them keeps
   * the rows a user abandons by quitting from accumulating forever.
   */
  private discardStaleSideChats(): void {
    const stale = this.db.prepare("SELECT id FROM chats WHERE tp = 'side'").pluck().all() as number[]
    this.db.transaction(() => stale.forEach((chatId) => this.removeChatRows(chatId)))()
  }

  private searchBatchTimer?: NodeJS.Immediate

  /**
   * Refills `chat_search` from every stored part, a batch per tick so startup
   * isn't held up. Parts written meanwhile go through `writeMessage`, and each
   * batch re-reads its rows inside its own transaction, so edits and deletes
   * between batches are respected.
   *
   * SQL reduces each part to the few fields `toSearchText` reads and skips
   * types it never indexes: parsing whole payloads (tool outputs included)
   * made the first rebuild of a real database take ~47s instead of ~6s.
   */
  private rebuildChatSearch(): void {
    const BATCH = 256
    this.db.exec('DELETE FROM chat_search')
    const types = INDEXED_PART_TYPES.map((type) => `'${type}'`).join(',')
    const batch = this.db.prepare(`
      SELECT p.id, ${SEARCH_FIELDS_SQL} AS fields, m.chat_id, m.uid, m.head ->> '$.role' AS role
      FROM chat_message_parts p JOIN chat_messages m ON m.id = p.message_id
      WHERE p.id > ? AND p.id <= ? AND p.payload ->> '$.type' IN (${types})
      ORDER BY p.id LIMIT ${BATCH}`)
    const lastId = this.db.prepare('SELECT coalesce(max(id), 0) FROM chat_message_parts').pluck().get() as number
    let cursor = 0
    const runBatch = this.db.transaction(() => {
      const rows = batch.all(cursor, lastId) as {
        id: number
        fields: string
        chat_id: number
        uid: string
        role: string | null
      }[]
      for (const row of rows) {
        const entry = toSearchText(JSON.parse(row.fields))
        if (entry) this.chatSt.insertIndex.run(row.id, entry.text, row.chat_id, row.uid, row.role, entry.kind)
        cursor = row.id
      }
      if (rows.length < BATCH) {
        this.set('chat_search_version', CHAT_SEARCH_VERSION)
        return true
      }
      return false
    })
    const next = () => {
      this.searchBatchTimer = undefined
      if (!runBatch()) this.searchBatchTimer = setImmediate(next)
    }
    next()
  }

  searchChats(query: string, limit?: number, signal?: AbortSignal): Promise<ChatSearchResult[]> {
    return searchChats(this.db, query, limit, signal)
  }

  /** Expose the underlying database for direct queries (e.g. embedding system). */
  getDatabase(): Database.Database {
    return this.db
  }

  // ---- KV Storage ----

  get<T = unknown>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
    if (!row) return undefined
    try {
      return JSON.parse(row.value) as T
    } catch {
      return undefined
    }
  }

  set<T = unknown>(key: string, value: T): void {
    const json = JSON.stringify(value)
    this.db
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, json)
  }

  delete(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key)
  }

  getAll<T = unknown>(): T | undefined {
    const rows = this.db.prepare('SELECT key, value FROM kv').all() as Array<{
      key: string
      value: string
    }>
    if (rows.length === 0) return undefined
    const result: Record<string, unknown> = {}
    for (const row of rows) {
      try {
        result[row.key] = JSON.parse(row.value)
      } catch {
        result[row.key] = row.value
      }
    }
    return result as T
  }

  setAll<T = unknown>(data: T): void {
    const record = data as Record<string, unknown>
    const upsert = this.db.prepare(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    const run = this.db.transaction((entries: Array<[string, unknown]>) => {
      for (const [key, value] of entries) {
        upsert.run(key, JSON.stringify(value))
      }
    })
    run(Object.entries(record))
  }

  keys(prefix?: string): string[] {
    if (!prefix) {
      const rows = this.db.prepare('SELECT key FROM kv').all() as Array<{ key: string }>
      return rows.map((r) => r.key)
    }
    const rows = this.db
      .prepare("SELECT key FROM kv WHERE key LIKE ? ESCAPE '\\'")
      .all(escapeLike(prefix) + '%') as Array<{ key: string }>
    return rows.map((r) => r.key)
  }

  /** Run multiple operations in a single transaction */
  transaction<R>(fn: () => R): R {
    return this.db.transaction(fn)()
  }

  // ---- Chat ----

  getChatEntry(chatId: number): ChatHistoryEntry | undefined {
    const meta = this.getChatMeta(chatId)
    if (!meta) return undefined
    const rows = this.db
      .prepare('SELECT id, head FROM chat_messages WHERE chat_id = ? ORDER BY message_index ASC')
      .all(chatId) as MessageHeadRow[]
    return { ...meta, messages: this.assembleMessages(rows) }
  }

  findLastChatMessage(chatId: number, match: (head: ChatMessageHead) => boolean): unknown {
    const rows = this.db
      .prepare('SELECT id, head FROM chat_messages WHERE chat_id = ? ORDER BY message_index DESC')
      .iterate(chatId) as IterableIterator<MessageHeadRow>
    let found: MessageHeadRow | undefined
    for (const row of rows) {
      if (!match(JSON.parse(row.head) as ChatMessageHead)) continue
      found = row
      break
    }
    return found && this.assembleMessages([found])[0]
  }

  countChatMessages(chatId: number): number {
    return this.db.prepare('SELECT COUNT(*) FROM chat_messages WHERE chat_id = ?').pluck().get(chatId) as number
  }

  // Read only call records. Regular turns should never load all tool output to find pending voice context.
  getVoiceCalls(chatId: number): unknown[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.message_index, m.head FROM chat_messages m
       JOIN chat_message_parts p ON p.message_id = m.id AND p.idx = 0
       WHERE m.chat_id = ? AND m.uid GLOB 'voice-call-*'
       AND json_array_length(p.payload, '$.data.leftover') > 0 AND json_extract(p.payload, '$.data.carriedInto') IS NULL
       ORDER BY m.message_index`,
      )
      .all(chatId) as MessageHeadRow[]
    return this.assembleMessages(rows)
  }

  getChatMessages(
    chatId: number,
    opts?: { before?: number; limit?: number },
  ): { messages: unknown[]; total: number; hasMore: boolean; nextCursor?: number } | undefined {
    const exists = this.db.prepare('SELECT 1 FROM chats WHERE id = ?').get(chatId)
    if (!exists) return undefined

    const total = this.countChatMessages(chatId)

    const limit = opts?.limit ?? 50
    const fetchLimit = limit + 1
    let messageRows: MessageHeadRow[]
    if (opts?.before !== undefined) {
      messageRows = this.db
        .prepare(
          'SELECT id, message_index, head FROM chat_messages WHERE chat_id = ? AND message_index < ? ORDER BY message_index DESC LIMIT ?',
        )
        .all(chatId, opts.before, fetchLimit) as MessageHeadRow[]
    } else {
      messageRows = this.db
        .prepare(
          'SELECT id, message_index, head FROM chat_messages WHERE chat_id = ? ORDER BY message_index DESC LIMIT ?',
        )
        .all(chatId, fetchLimit) as MessageHeadRow[]
    }

    const hasMore = messageRows.length > limit
    if (hasMore) messageRows = messageRows.slice(0, limit)
    messageRows.reverse()
    // nextCursor is the message_index of the first returned row (to pass as `before` for next page)
    const nextCursor = hasMore && messageRows.length > 0 ? messageRows[0].message_index : undefined
    return { messages: this.assembleMessages(messageRows), total, hasMore, nextCursor }
  }

  getChatMessageParts(
    chatId: number,
    uid: string,
    positions: readonly number[],
  ): Array<{ position: number; part: unknown }> {
    const rows = this.db
      .prepare(
        `SELECT p.idx, p.payload FROM chat_messages m JOIN chat_message_parts p ON p.message_id = m.id
         WHERE m.chat_id = ? AND m.uid = ? AND p.idx IN (SELECT value FROM json_each(?)) ORDER BY p.idx`,
      )
      .all(chatId, uid, JSON.stringify(positions)) as Array<{ idx: number; payload: string }>
    return rows.map((row) => ({ position: row.idx, part: JSON.parse(row.payload) as unknown }))
  }

  /** The given messages in the given order, each with its parts put back in. */
  private assembleMessages(rows: readonly MessageHeadRow[]): unknown[] {
    if (rows.length === 0) return []
    const partRows = this.db
      .prepare(
        'SELECT message_id, payload FROM chat_message_parts WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY message_id, idx',
      )
      .all(JSON.stringify(rows.map((row) => row.id))) as Array<{ message_id: number; payload: string }>
    const partsByMessage = new Map<number, unknown[]>()
    for (const part of partRows) {
      let parts = partsByMessage.get(part.message_id)
      if (!parts) partsByMessage.set(part.message_id, (parts = []))
      parts.push(JSON.parse(part.payload))
    }
    return rows.map((row) => ({
      ...(JSON.parse(row.head) as Record<string, unknown>),
      parts: partsByMessage.get(row.id) ?? [],
    }))
  }

  getChatMeta(chatId: number): ChatMeta | undefined {
    const row = this.db
      .prepare(
        'SELECT id, tp, title, workspace_id, model, provider_id, session_id, thinking_level, updated_at, metadata, actor_agent_id FROM chats WHERE id = ?',
      )
      .get(chatId) as ChatRow | undefined
    if (!row) return undefined

    return {
      tp: row.tp as ChatType,
      ...chatIdentity(row),
      title: row.title,
      workspaceId: row.workspace_id ?? undefined,
      model: row.model ?? undefined,
      providerId: row.provider_id ?? undefined,
      sessionId: row.session_id ?? undefined,
      thinkingLevel: row.thinking_level ?? undefined,
      updatedAt: row.updated_at,
    }
  }

  private chatStatements?: ChatStatements

  /** Prepared once: a running turn writes its reply every second or so. */
  private get chatSt(): ChatStatements {
    return (this.chatStatements ??= prepareChatStatements(this.db))
  }

  createChat(input: CreateChatInput): number {
    return this.db.transaction((): number => {
      const result = this.chatSt.insertChat.run(
        input.tp,
        input.title,
        input.workspaceId ?? null,
        input.model ?? null,
        input.providerId ?? null,
        input.sessionId ?? null,
        input.thinkingLevel ?? null,
        input.updatedAt,
        input.metadata ? JSON.stringify(input.metadata) : null,
      )
      const chatId = Number(result.lastInsertRowid)
      for (const message of input.messages ?? []) this.writeMessage(chatId, { message })
      return chatId
    })()
  }

  putChatMessage(chatId: number, input: PutChatMessageInput): PutChatMessageResult | undefined {
    return this.db.transaction((): PutChatMessageResult | undefined => {
      if (!this.chatSt.selectChatId.get(chatId)) return undefined
      const result = this.writeMessage(chatId, input)
      if (result.written) this.runUpdateConfig(chatId, input.chat ?? {}, input.updatedAt)
      return result
    })()
  }

  deleteChatMessage(chatId: number, uid: string): boolean {
    return this.db.transaction((): boolean => {
      const st = this.chatSt
      const messageId = (st.selectMessage.get(chatId, uid) as { id: number } | undefined)?.id
      if (messageId === undefined) return false
      st.truncateIndex.run(messageId, 0)
      st.deletePartsFrom.run(messageId, 0)
      st.deleteMessage.run(messageId)
      return true
    })()
  }

  updateChatConfig(chatId: number, patch: ChatConfigPatch): void {
    this.runUpdateConfig(chatId, patch, undefined)
  }

  switchChatAgent(chatId: number, providerId: string, model: string | undefined): void {
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE chats SET provider_id = ?, model = ?, thinking_level = NULL WHERE id = ?')
        .run(providerId, model ?? null, chatId)
      const metadata = this.getChatMeta(chatId)?.metadata
      if (metadata?.modeId !== undefined) {
        const { modeId: _modeId, ...rest } = metadata
        this.updateChatMetadata(chatId, rest)
      }
    })()
  }

  private runUpdateConfig(chatId: number, patch: ChatConfigPatch, updatedAt: number | undefined): void {
    this.chatSt.updateConfig.run({
      id: chatId,
      tp: patch.tp ?? null,
      title: patch.title ?? null,
      workspaceId: patch.workspaceId ?? null,
      model: patch.model ?? null,
      providerId: patch.providerId ?? null,
      sessionId: patch.sessionId ?? null,
      thinkingLevel: patch.thinkingLevel ?? null,
      updatedAt: updatedAt ?? null,
    })
  }

  /** The body of `putChatMessage`; the caller holds the transaction and has checked the chat exists. */
  private writeMessage(chatId: number, input: PutChatMessageInput): PutChatMessageResult {
    const st = this.chatSt
    const { parts, ...head } = input.message
    const role = head.role ?? null
    const uid = input.message.id
    if (!uid) throw new Error('A chat message needs an id')

    let messageId = (st.selectMessage.get(chatId, uid) as { id: number } | undefined)?.id
    if (messageId !== undefined && input.ifAbsent) return { written: false, bytes: 0 }

    const headJson = JSON.stringify(head)
    let bytes = headJson.length
    if (messageId !== undefined) {
      st.updateHead.run(headJson, messageId)
    } else {
      const last = st.selectLastMessage.get(chatId) as { id: number; uid: string; message_index: number } | undefined
      let index = last ? last.message_index + 1 : 0
      if (last && input.before === last.uid) {
        // Only ever the reply a turn is writing, which is the chat's last
        // message: it moves one place down and the new message takes its slot.
        st.moveMessage.run(index, last.id)
        index = last.message_index
      }
      messageId = Number(st.insertMessage.run(chatId, uid, index, headJson).lastInsertRowid)
    }

    for (const i of input.partIndices ?? parts.keys()) {
      if (i < 0 || i >= parts.length) continue
      const payload = JSON.stringify(parts[i]) ?? 'null'
      // Direct parts-table writers must keep the index in this same transaction.
      const row = st.upsertPart.get(messageId, i, payload) as { id: number }
      st.deleteIndex.run(row.id)
      const entry = toSearchText(parts[i])
      if (entry) st.insertIndex.run(row.id, entry.text, chatId, uid, role, entry.kind)
      bytes += payload.length
    }
    st.truncateIndex.run(messageId, parts.length)
    st.deletePartsFrom.run(messageId, parts.length)
    return { written: true, bytes }
  }

  // `updated_at` means "when this conversation last gained a message" — the
  // chat list sorts on it and the client times prompt-cache expiry from it.
  // Session-id capture and metadata bookkeeping (mobile stream status, mode
  // switches) are neither, so they deliberately leave the column alone.
  updateChatSessionId(chatId: number, sessionId: string): void {
    this.db.prepare('UPDATE chats SET session_id = ? WHERE id = ?').run(sessionId, chatId)
  }

  findChatBySessionId(sessionId: string): (import('../types/chat.js').ChatMeta & { id: number }) | undefined {
    const row = this.db.prepare('SELECT id FROM chats WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(sessionId) as
      { id: number } | undefined
    if (!row) return undefined
    const meta = this.getChatMeta(row.id)
    return meta ? { ...meta, id: row.id } : undefined
  }

  updateChatMetadata(chatId: number, metadata: import('../types/chat.js').ChatMetadata): void {
    this.db.prepare('UPDATE chats SET metadata = ? WHERE id = ?').run(JSON.stringify(metadata), chatId)
  }

  listReviewChats(): import('@shared/code-review').ReviewChat[] {
    const rows = this.db
      .prepare(
        "SELECT id, title, provider_id, json_extract(metadata, '$.codeReview.url') AS url FROM chats WHERE tp = 'review' ORDER BY id",
      )
      .all() as { id: number; title: string; provider_id: string | null; url: string | null }[]
    return rows.flatMap((row) =>
      row.url
        ? [{ url: row.url, chatId: row.id, title: row.title, ...(row.provider_id && { providerId: row.provider_id }) }]
        : [],
    )
  }

  // --- Workflow event log (0038) ---------------------------------------------
  // One append-only table plus a derived index. There is no snapshot column and
  // no second table holding the same facts: everything the panel shows is folded
  // from these rows (services/workflow/fold.ts).

  appendWorkflowEvents(rows: import('./interface.js').WorkflowEventInput[]): number {
    if (rows.length === 0) return this.lastWorkflowEventId()
    const insert = this.db.prepare('INSERT INTO workflow_events (run_id, ts, kind, data) VALUES (?, ?, ?, ?)')
    // One transaction: a batch of chunks (or a settle plus its trailing events)
    // must never be half-visible to a reader folding a view.
    const runAll = this.db.transaction((batch: import('./interface.js').WorkflowEventInput[]) => {
      let lastId = 0
      for (const row of batch) {
        lastId = Number(insert.run(row.runId, row.ts, row.kind, row.data).lastInsertRowid)
      }
      return lastId
    })
    return runAll(rows)
  }

  private mapWorkflowEventRow(row: WorkflowEventDbRow): import('./interface.js').WorkflowEventRow {
    return { id: row.id, runId: row.run_id, ts: row.ts, kind: row.kind, data: row.data }
  }

  /** Shared WHERE-builder for the three event reads. */
  private workflowEventFilter(opts?: import('./interface.js').WorkflowEventQuery): {
    sql: string
    params: unknown[]
  } {
    const clauses: string[] = []
    const params: unknown[] = []
    if (opts?.sinceId != null) {
      clauses.push('id > ?')
      params.push(opts.sinceId)
    }
    if (opts?.kinds?.length) {
      clauses.push(`kind IN (${opts.kinds.map(() => '?').join(', ')})`)
      params.push(...opts.kinds)
    }
    if (opts?.excludeKinds?.length) {
      clauses.push(`kind NOT IN (${opts.excludeKinds.map(() => '?').join(', ')})`)
      params.push(...opts.excludeKinds)
    }
    return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params }
  }

  readWorkflowEvents(
    runId: string,
    opts?: import('./interface.js').WorkflowEventQuery,
  ): import('./interface.js').WorkflowEventRow[] {
    const filter = this.workflowEventFilter(opts)
    const rows = this.db
      .prepare(
        `SELECT id, run_id, ts, kind, data FROM workflow_events
         WHERE run_id = ?${filter.sql} ORDER BY id ASC${opts?.limit != null ? ' LIMIT ?' : ''}`,
      )
      .all(runId, ...filter.params, ...(opts?.limit != null ? [opts.limit] : [])) as WorkflowEventDbRow[]
    return rows.map((row) => this.mapWorkflowEventRow(row))
  }

  readWorkflowEventsForRuns(
    runIds: string[],
    opts?: import('./interface.js').WorkflowEventQuery,
  ): import('./interface.js').WorkflowEventRow[] {
    if (runIds.length === 0) return []
    const filter = this.workflowEventFilter(opts)
    const rows = this.db
      .prepare(
        `SELECT id, run_id, ts, kind, data FROM workflow_events
         WHERE run_id IN (${runIds.map(() => '?').join(', ')})${filter.sql} ORDER BY id ASC`,
      )
      .all(...runIds, ...filter.params) as WorkflowEventDbRow[]
    return rows.map((row) => this.mapWorkflowEventRow(row))
  }

  readWorkflowEventsSince(
    sinceId: number,
    opts?: { excludeKinds?: string[]; limit?: number },
  ): import('./interface.js').WorkflowEventRow[] {
    const filter = this.workflowEventFilter({ excludeKinds: opts?.excludeKinds })
    const rows = this.db
      .prepare(
        `SELECT id, run_id, ts, kind, data FROM workflow_events
         WHERE id > ?${filter.sql} ORDER BY id ASC${opts?.limit != null ? ' LIMIT ?' : ''}`,
      )
      .all(sinceId, ...filter.params, ...(opts?.limit != null ? [opts.limit] : [])) as WorkflowEventDbRow[]
    return rows.map((row) => this.mapWorkflowEventRow(row))
  }

  lastWorkflowEventId(): number {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM workflow_events').get() as { id: number | null } | undefined
    return row?.id ?? 0
  }

  upsertWorkflowRunIndex(row: import('./interface.js').WorkflowRunIndexRow): void {
    this.db
      .prepare(
        `INSERT INTO workflow_run_index (run_id, chat_id, name, status, started_at, ended_at, sort_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           chat_id = excluded.chat_id,
           name = excluded.name,
           status = excluded.status,
           started_at = excluded.started_at,
           ended_at = excluded.ended_at,
           sort_at = excluded.sort_at`,
      )
      .run(row.runId, row.chatId, row.name, row.status, row.startedAt, row.endedAt, row.endedAt ?? row.startedAt)
  }

  private mapWorkflowRunIndexRow(row: WorkflowRunIndexDbRow): import('./interface.js').WorkflowRunIndexRow {
    return {
      runId: row.run_id,
      chatId: row.chat_id,
      name: row.name,
      status: row.status,
      startedAt: row.started_at,
      endedAt: row.ended_at,
    }
  }

  listWorkflowRunIndex(limit = 50): import('./interface.js').WorkflowRunIndexRow[] {
    const rows = this.db
      .prepare(
        `SELECT run_id, chat_id, name, status, started_at, ended_at
         FROM workflow_run_index ORDER BY sort_at DESC LIMIT ?`,
      )
      .all(limit) as WorkflowRunIndexDbRow[]
    return rows.map((row) => this.mapWorkflowRunIndexRow(row))
  }

  getWorkflowRunIndex(runId: string): import('./interface.js').WorkflowRunIndexRow | undefined {
    const row = this.db
      .prepare(
        `SELECT run_id, chat_id, name, status, started_at, ended_at
         FROM workflow_run_index WHERE run_id = ?`,
      )
      .get(runId) as WorkflowRunIndexDbRow | undefined
    return row ? this.mapWorkflowRunIndexRow(row) : undefined
  }

  listRunningWorkflowRunIds(): string[] {
    const rows = this.db.prepare("SELECT run_id FROM workflow_run_index WHERE status = 'running'").all() as {
      run_id: string
    }[]
    return rows.map((row) => row.run_id)
  }

  /**
   * A chat and what is stored of it. By its own id throughout: "whatever no chat
   * points to" reads every part there is, seconds in a large history. Search
   * first, since its rows are found through the parts.
   */
  private removeChatRows(chatId: number): void {
    this.db
      .prepare(
        'DELETE FROM chat_search WHERE rowid IN (SELECT p.id FROM chat_message_parts p JOIN chat_messages m ON m.id=p.message_id WHERE m.chat_id=?)',
      )
      .run(chatId)
    this.db
      .prepare('DELETE FROM chat_message_parts WHERE message_id IN (SELECT id FROM chat_messages WHERE chat_id = ?)')
      .run(chatId)
    this.db.prepare('DELETE FROM chat_messages WHERE chat_id = ?').run(chatId)
    this.removeCheckpoints(chatId)
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
  }

  deleteChatEntry(chatId: number): void {
    if (this.getChatScope(chatId)) throw new Error('Managed chat cannot be deleted')
    const task = this.taskGetByConversation(chatId)
    const removed = this.db.transaction(() => {
      const link = this.coordinators.removeChatLinks(chatId)
      this.removeChatRows(chatId)
      return link
    })()
    if (removed) this.coordinators.publish({ type: 'links-changed', ...removed })
    // The task this conversation worked on has nobody on it any more.
    if (task) {
      const open = task.status === 'in_progress' || task.status === 'needs_input'
      this.taskUpdate(
        task.id,
        { executionChatId: null, ...(open && { status: 'todo' as const }) },
        { type: 'system', name: 'system' },
      )
      broadcastTask(this, task.id)
    }
  }

  listChatEntries(query?: ListChatEntriesQuery): ChatHistoryListItem[] {
    const whereClauses: string[] = []
    const params: (string | number)[] = []

    whereClauses.push('(scope_kind IS NULL OR first_started_at IS NOT NULL)')
    if (query?.excludeCoordinators) whereClauses.push('id NOT IN (SELECT chat_id FROM coordinators)')
    if (query?.workspaceId !== undefined) {
      whereClauses.push('workspace_id = ?')
      params.push(query.workspaceId)
    }
    if (query?.tp !== undefined && query.withRemoteAgents) {
      whereClauses.push(
        "(tp = ? OR (tp = 'subagent' AND json_extract(metadata, '$.externalAgent.remoteParent') IS NOT NULL))",
      )
      params.push(query.tp)
    } else if (query?.tp !== undefined) {
      whereClauses.push('tp = ?')
      params.push(query.tp)
    } else {
      // Workspace history includes its workflow/spec agents. Keep those out of
      // the global list, where large runs would bury ordinary conversations.
      // Side chats remain reachable only through their owning tab, and a review
      // only through its pull request.
      whereClauses.push(
        query?.workspaceId !== undefined
          ? "tp NOT IN ('side', 'review')"
          : "tp NOT IN ('side', 'review', 'workflow-agent')",
      )
    }

    if (query?.before) {
      whereClauses.push('(updated_at, id) < (?, ?)')
      params.push(query.before.updatedAt, query.before.id)
    }

    const where = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''

    // Paging is opt-in: without `limit` this still returns the whole workspace,
    // which callers like the canvas picker (tp='canvas', a handful of rows) rely
    // on. The chat history UI passes a limit so a workspace with hundreds of
    // conversations doesn't ship them all in one response.
    let pagination = ''
    if (query?.limit !== undefined) {
      pagination = 'LIMIT ?'
      params.push(query.limit)
      if (query.offset) {
        pagination += ' OFFSET ?'
        params.push(query.offset)
      }
    }

    // Walk the message/part indexes backwards and look up finished text by
    // rowid. This skips tool payloads and never loads a transcript into JS.
    const preview = query?.preview
      ? `, (
      SELECT substr(s.text, 1, 160)
      FROM chat_messages m
      JOIN chat_message_parts p ON p.message_id = m.id
      JOIN chat_search s ON s.rowid = p.id
      WHERE m.chat_id = chats.id AND s.kind = 'text' AND s.role IN ('user', 'assistant')
      ORDER BY m.message_index DESC, p.idx DESC
      LIMIT 1
    ) AS preview`
      : ''
    const sql = `
      SELECT id, tp, title, model, provider_id, session_id, thinking_level, updated_at, metadata, workspace_id, actor_agent_id${preview}
      FROM chats
      ${where}
      ORDER BY updated_at DESC, id DESC
      ${pagination}
    `
    const rows = this.db.prepare(sql).all(...params) as (ChatRow & { preview?: string | null })[]

    return rows.map((row) => ({
      id: row.id,
      ...chatIdentity(row),
      tp: row.tp as ChatType,
      title: row.title,
      ...(row.preview && { preview: row.preview }),
      updatedAt: row.updated_at,
      model: row.model ?? undefined,
      providerId: row.provider_id ?? undefined,
      sessionId: row.session_id ?? undefined,
      thinkingLevel: row.thinking_level ?? undefined,
      workspaceId: row.workspace_id ?? null,
    }))
  }

  // ---- Cronjob ----

  listCronjobs(): CronjobTask[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          id, name, enabled, task_type, coordinator_chat_id, canvas_workflow_id,
          workspace_id,
          provider_id, model_id, mode_id, thinking_level,
          prompt, schedule_type, schedule_time, schedule_days, schedule_minutes, schedule_end_time,
          created_at, updated_at, last_run_at, next_run_at,
          last_result_status, last_result_output, last_result_error,
          last_result_finished_at, last_result_duration_ms
        FROM cronjobs
        ORDER BY updated_at DESC
      `,
      )
      .all() as CronjobRow[]
    return rows.map((row) => rowToCronjobTask(row))
  }

  getCronjobById(id: number): CronjobTask | undefined {
    const row = this.db
      .prepare(
        `
        SELECT
          id, name, enabled, task_type, coordinator_chat_id, canvas_workflow_id,
          workspace_id,
          provider_id, model_id, mode_id, thinking_level,
          prompt, schedule_type, schedule_time, schedule_days, schedule_minutes, schedule_end_time,
          created_at, updated_at, last_run_at, next_run_at,
          last_result_status, last_result_output, last_result_error,
          last_result_finished_at, last_result_duration_ms
        FROM cronjobs
        WHERE id = ?
      `,
      )
      .get(id) as CronjobRow | undefined
    return row ? rowToCronjobTask(row) : undefined
  }

  upsertCronjob(job: CronjobTask): void {
    const schedule = toCronjobScheduleSql(job.schedule)
    const lastResult = job.lastResult

    if (job.id <= 0) {
      const result = this.db
        .prepare(
          `
          INSERT INTO cronjobs (
            name, enabled, task_type, coordinator_chat_id, canvas_workflow_id,
            workspace_id,
            provider_id, model_id, mode_id, thinking_level,
            prompt, schedule_type, schedule_time, schedule_days, schedule_minutes, schedule_end_time,
            created_at, updated_at, last_run_at, next_run_at,
            last_result_status, last_result_output, last_result_error,
            last_result_finished_at, last_result_duration_ms
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          job.name,
          job.enabled ? 1 : 0,
          job.taskType,
          job.coordinatorChatId ?? null,
          job.canvasWorkflowId ?? null,
          job.workspaceId ?? null,
          job.providerId,
          job.modelId ?? null,
          job.modeId ?? null,
          job.thinkingLevel ?? null,
          job.prompt,
          schedule.type,
          schedule.time,
          schedule.days,
          schedule.intervalMinutes,
          schedule.endTime,
          job.createdAt,
          job.updatedAt,
          job.lastRunAt ?? null,
          job.nextRunAt ?? null,
          lastResult?.status ?? null,
          lastResult?.output ?? null,
          lastResult?.error ?? null,
          lastResult?.finishedAt ?? null,
          lastResult?.durationMs ?? null,
        )
      job.id = Number(result.lastInsertRowid)
      return
    }

    this.db
      .prepare(
        `
        INSERT INTO cronjobs (
          id, name, enabled, task_type, coordinator_chat_id, canvas_workflow_id,
          workspace_id,
          provider_id, model_id, mode_id, thinking_level,
          prompt, schedule_type, schedule_time, schedule_days, schedule_minutes, schedule_end_time,
          created_at, updated_at, last_run_at, next_run_at,
          last_result_status, last_result_output, last_result_error,
          last_result_finished_at, last_result_duration_ms
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          enabled = excluded.enabled,
          task_type = excluded.task_type,
          coordinator_chat_id = excluded.coordinator_chat_id,
          canvas_workflow_id = excluded.canvas_workflow_id,
          workspace_id = excluded.workspace_id,
          provider_id = excluded.provider_id,
          model_id = excluded.model_id,
          mode_id = excluded.mode_id,
          thinking_level = excluded.thinking_level,
          prompt = excluded.prompt,
          schedule_type = excluded.schedule_type,
          schedule_time = excluded.schedule_time,
          schedule_days = excluded.schedule_days,
          schedule_minutes = excluded.schedule_minutes,
          schedule_end_time = excluded.schedule_end_time,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          last_run_at = excluded.last_run_at,
          next_run_at = excluded.next_run_at,
          last_result_status = excluded.last_result_status,
          last_result_output = excluded.last_result_output,
          last_result_error = excluded.last_result_error,
          last_result_finished_at = excluded.last_result_finished_at,
          last_result_duration_ms = excluded.last_result_duration_ms
      `,
      )
      .run(
        job.id,
        job.name,
        job.enabled ? 1 : 0,
        job.taskType,
        job.coordinatorChatId ?? null,
        job.canvasWorkflowId ?? null,
        job.workspaceId ?? null,
        job.providerId,
        job.modelId ?? null,
        job.modeId ?? null,
        job.thinkingLevel ?? null,
        job.prompt,
        schedule.type,
        schedule.time,
        schedule.days,
        schedule.intervalMinutes,
        schedule.endTime,
        job.createdAt,
        job.updatedAt,
        job.lastRunAt ?? null,
        job.nextRunAt ?? null,
        lastResult?.status ?? null,
        lastResult?.output ?? null,
        lastResult?.error ?? null,
        lastResult?.finishedAt ?? null,
        lastResult?.durationMs ?? null,
      )
  }

  deleteCronjobById(id: number): boolean {
    const result = this.db.prepare('DELETE FROM cronjobs WHERE id = ?').run(id)
    return result.changes > 0
  }

  listCronjobRuns(jobId: number): CronjobExecutionHistoryItem[] {
    const rows = this.db
      .prepare(
        `
        SELECT id, chat_id, cronjob_id, timestamp, title, status, provider_id, model
        FROM cronjob_runs
        WHERE cronjob_id = ?
        ORDER BY timestamp DESC
      `,
      )
      .all(jobId) as CronjobRunRow[]

    return rows.map((row) => ({
      chatId: row.chat_id ?? undefined,
      jobId: row.cronjob_id,
      timestamp: row.timestamp,
      title: row.title,
      status: toCronjobHistoryStatus(row.status),
      providerId: row.provider_id ?? undefined,
      model: row.model ?? undefined,
    }))
  }

  addCronjobRun(entry: CronjobExecutionHistoryItem): void {
    this.db
      .prepare(
        `
        INSERT INTO cronjob_runs (chat_id, cronjob_id, timestamp, title, status, provider_id, model)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET
          cronjob_id = excluded.cronjob_id,
          timestamp = excluded.timestamp,
          title = excluded.title,
          status = excluded.status,
          provider_id = excluded.provider_id,
          model = excluded.model
      `,
      )
      .run(
        entry.chatId ?? null,
        entry.jobId,
        entry.timestamp,
        entry.title,
        entry.status,
        entry.providerId ?? null,
        entry.model ?? null,
      )
  }

  // ---- Memory Maintenance ----

  getMemoryMaintenanceConfig(): MemoryMaintenanceConfig {
    const row = this.db
      .prepare(
        'SELECT enabled, schedule_time, provider_id, model_id, layer1_enabled, max_sessions_per_run, updated_at FROM memory_maintenance_config WHERE id = 1',
      )
      .get() as
      | {
          enabled: number
          schedule_time: string
          provider_id: string | null
          model_id: string | null
          layer1_enabled: number
          max_sessions_per_run: number
          updated_at: number
        }
      | undefined

    if (!row) {
      const now = Date.now()
      this.db.prepare('INSERT INTO memory_maintenance_config (id, updated_at) VALUES (1, ?)').run(now)
      return {
        enabled: true,
        scheduleTime: '04:00',
        layer1Enabled: true,
        maxSessionsPerRun: 50,
        updatedAt: now,
      }
    }

    return {
      enabled: row.enabled === 1,
      scheduleTime: row.schedule_time,
      providerId: row.provider_id ?? undefined,
      modelId: row.model_id ?? undefined,
      layer1Enabled: row.layer1_enabled === 1,
      maxSessionsPerRun: row.max_sessions_per_run,
      updatedAt: row.updated_at,
    }
  }

  updateMemoryMaintenanceConfig(updates: Partial<Omit<MemoryMaintenanceConfig, 'updatedAt'>>): MemoryMaintenanceConfig {
    const current = this.getMemoryMaintenanceConfig()
    const merged = { ...current, ...updates }
    const now = Date.now()
    this.db
      .prepare(
        `UPDATE memory_maintenance_config SET
          enabled = ?, schedule_time = ?, provider_id = ?, model_id = ?,
          layer1_enabled = ?, max_sessions_per_run = ?, updated_at = ?
        WHERE id = 1`,
      )
      .run(
        merged.enabled ? 1 : 0,
        merged.scheduleTime,
        merged.providerId ?? null,
        merged.modelId ?? null,
        merged.layer1Enabled ? 1 : 0,
        merged.maxSessionsPerRun,
        now,
      )
    return { ...merged, updatedAt: now }
  }

  listMemoryMaintenanceCandidates(opts: {
    olderThanMs: number
    newerThanMs?: number
    limit: number
    /** Evaluation: exactly these chats, regardless of activity window and watermark. */
    chatIds?: number[]
  }): ChatExtractionCandidate[] {
    const now = Date.now()
    const upperCutoff = now - opts.olderThanMs
    const lowerCutoff = opts.newerThanMs != null ? now - opts.newerThanMs : null

    // Personal notes and project work must not enter the account-wide memory index,
    // including explicit evaluation runs and side chats forked from a private session.
    const clauses = [
      'NOT EXISTS (SELECT 1 FROM coordinators WHERE chat_id=c.id)',
      "json_extract(c.metadata,'$.externalAgent.operationId') IS NULL",
      `NOT (c.tp='side' AND EXISTS (
        SELECT 1 FROM chats parent WHERE parent.id=json_extract(c.metadata,'$.parentChatId')
        AND (EXISTS (SELECT 1 FROM coordinators WHERE chat_id=parent.id)
          OR json_extract(parent.metadata,'$.externalAgent.operationId') IS NOT NULL)
      ))`,
    ]
    const params: unknown[] = []
    if (opts.chatIds) {
      clauses.push(`c.id IN (${opts.chatIds.map(() => '?').join(',') || 'NULL'})`)
      params.push(...opts.chatIds)
    } else {
      clauses.push('c.updated_at <= ?')
      params.push(upperCutoff)
      if (lowerCutoff != null) {
        clauses.push('c.updated_at >= ?')
        params.push(lowerCutoff)
      }
      clauses.push(
        `EXISTS (
          SELECT 1 FROM chat_messages m
          WHERE m.chat_id = c.id
            AND (c.last_extracted_message_index IS NULL OR m.message_index > c.last_extracted_message_index)
        )`,
      )
    }
    params.push(opts.limit)

    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.provider_id, c.updated_at, c.last_extracted_message_index,
                (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS total_messages,
                (SELECT MAX(m.message_index) FROM chat_messages m WHERE m.chat_id = c.id) AS max_index,
                w.worktree_path AS workspace_path, p.name AS project_name
         FROM chats c
         LEFT JOIN workspaces w ON w.id = c.workspace_id
         LEFT JOIN projects p ON p.id = w.project_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY c.updated_at DESC
         LIMIT ?`,
      )
      .all(...params) as Array<{
      id: number
      title: string
      provider_id: string | null
      updated_at: number
      last_extracted_message_index: number | null
      total_messages: number
      max_index: number | null
      workspace_path: string | null
      project_name: string | null
    }>

    return rows.map((row) => ({
      chatId: row.id,
      title: row.title,
      providerId: row.provider_id ?? undefined,
      updatedAt: row.updated_at,
      totalMessages: row.total_messages,
      lastExtractedMessageIndex: row.last_extracted_message_index,
      projectName: row.project_name ?? undefined,
      workspacePath: row.workspace_path ?? undefined,
    }))
  }

  setChatLastExtractedMessageIndex(chatId: number, messageIndex: number): void {
    this.db.prepare('UPDATE chats SET last_extracted_message_index = ? WHERE id = ?').run(messageIndex, chatId)
  }

  getChatMessagesWithIndex(
    chatId: number,
    opts: { afterIndex: number | null; limit?: number },
  ): import('./interface.js').ChatMessageRow[] {
    const limit = opts.limit ?? 2000
    const afterIndex = opts.afterIndex ?? -1
    const rows = this.db
      .prepare(
        'SELECT id, message_index, head FROM chat_messages WHERE chat_id = ? AND message_index > ? ORDER BY message_index ASC LIMIT ?',
      )
      .all(chatId, afterIndex, limit) as Array<MessageHeadRow & { message_index: number }>

    const messages = this.assembleMessages(rows)
    return rows.map((row, i) => ({
      messageIndex: row.message_index,
      payload: messages[i],
    }))
  }

  createMemoryMaintenanceRun(input: CreateMemoryMaintenanceRunInput): MemoryMaintenanceRun {
    const result = this.db
      .prepare(
        `INSERT INTO memory_maintenance_runs
          (started_at, layer, provider_id, model_id, status, trigger)
         VALUES (?, ?, ?, ?, 'running', ?)`,
      )
      .run(input.startedAt, input.layer, input.providerId ?? null, input.modelId ?? null, input.trigger)

    return {
      id: Number(result.lastInsertRowid),
      startedAt: input.startedAt,
      layer: input.layer,
      providerId: input.providerId,
      modelId: input.modelId,
      sessionsProcessed: 0,
      chunksProcessed: 0,
      memoriesWritten: 0,
      status: 'running',
      trigger: input.trigger,
    }
  }

  updateMemoryMaintenanceRun(id: number, updates: UpdateMemoryMaintenanceRunInput): void {
    const fields: string[] = []
    const values: unknown[] = []

    const map: Array<[keyof UpdateMemoryMaintenanceRunInput, string]> = [
      ['finishedAt', 'finished_at'],
      ['sessionsProcessed', 'sessions_processed'],
      ['chunksProcessed', 'chunks_processed'],
      ['memoriesWritten', 'memories_written'],
      ['status', 'status'],
      ['error', 'error'],
    ]

    for (const [key, column] of map) {
      if (updates[key] !== undefined) {
        fields.push(`${column} = ?`)
        values.push(updates[key])
      }
    }

    if (fields.length === 0) return
    values.push(id)
    this.db.prepare(`UPDATE memory_maintenance_runs SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  }

  abortInterruptedMemoryMaintenanceRuns(): number {
    return this.db
      .prepare(
        `UPDATE memory_maintenance_runs
            SET status = 'aborted', finished_at = ?, error = COALESCE(error, 'Interrupted: the server stopped during the run')
          WHERE status = 'running'`,
      )
      .run(Date.now()).changes
  }

  listMemoryMaintenanceRuns(limit = 20): MemoryMaintenanceRun[] {
    const rows = this.db
      .prepare(
        `SELECT id, started_at, finished_at, layer, provider_id, model_id,
                sessions_processed, chunks_processed, memories_written,
                status, trigger, error
         FROM memory_maintenance_runs
         ORDER BY started_at DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number
      started_at: number
      finished_at: number | null
      layer: string
      provider_id: string | null
      model_id: string | null
      sessions_processed: number
      chunks_processed: number
      memories_written: number
      status: string
      trigger: string
      error: string | null
    }>

    return rows.map((row) => ({
      id: row.id,
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? undefined,
      layer: row.layer as MemoryMaintenanceRun['layer'],
      providerId: row.provider_id ?? undefined,
      modelId: row.model_id ?? undefined,
      sessionsProcessed: row.sessions_processed,
      chunksProcessed: row.chunks_processed,
      memoriesWritten: row.memories_written,
      status: row.status as MemoryMaintenanceRun['status'],
      trigger: row.trigger as MemoryMaintenanceRun['trigger'],
      error: row.error ?? undefined,
    }))
  }

  // ---- Checkpoint ----

  saveCheckpoint(chatId: number, messageUid: string, entry: CheckpointRecord): void {
    // Re-saving a checkpoint means the turn is (re)starting, so any previously
    // recorded end snapshot and overlap verdict no longer describe it — write
    // them back as given.
    this.db
      .prepare(
        `
        INSERT INTO checkpoints (chat_id, message_uid, snapshot_id, end_snapshot_id, overlapped, tracked, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, message_uid) DO UPDATE SET
          snapshot_id = excluded.snapshot_id,
          end_snapshot_id = excluded.end_snapshot_id,
          overlapped = excluded.overlapped,
          tracked = excluded.tracked,
          created_at = excluded.created_at
      `,
      )
      .run(
        chatId,
        messageUid,
        entry.snapshotId,
        entry.endSnapshotId ?? null,
        entry.overlapped === undefined ? null : entry.overlapped ? 1 : 0,
        entry.tracked ? 1 : null,
        entry.createdAt,
      )
  }

  setCheckpointEnd(chatId: number, messageUid: string, endSnapshotId: string, overlapped?: boolean): void {
    this.db
      .prepare('UPDATE checkpoints SET end_snapshot_id = ?, overlapped = ? WHERE chat_id = ? AND message_uid = ?')
      .run(endSnapshotId, overlapped === undefined ? null : overlapped ? 1 : 0, chatId, messageUid)
  }

  getCheckpoint(chatId: number, messageUid: string): CheckpointRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT snapshot_id, end_snapshot_id, overlapped, tracked, created_at FROM checkpoints WHERE chat_id = ? AND message_uid = ?',
      )
      .get(chatId, messageUid) as Omit<CheckpointRow, 'message_uid'> | undefined
    if (!row) return undefined
    return {
      snapshotId: row.snapshot_id,
      endSnapshotId: row.end_snapshot_id ?? undefined,
      overlapped: row.overlapped === null ? undefined : row.overlapped === 1,
      tracked: row.tracked === 1,
      createdAt: row.created_at,
    }
  }

  listCheckpoints(chatId: number): Record<string, CheckpointRecord> {
    const rows = this.db
      .prepare(
        'SELECT message_uid, snapshot_id, end_snapshot_id, overlapped, tracked, created_at FROM checkpoints WHERE chat_id = ? ORDER BY created_at DESC',
      )
      .all(chatId) as CheckpointRow[]
    const result: Record<string, CheckpointRecord> = {}
    for (const row of rows) {
      result[row.message_uid] = {
        snapshotId: row.snapshot_id,
        endSnapshotId: row.end_snapshot_id ?? undefined,
        overlapped: row.overlapped === null ? undefined : row.overlapped === 1,
        tracked: row.tracked === 1,
        createdAt: row.created_at,
      }
    }
    return result
  }

  removeCheckpoints(chatId: number): void {
    this.db.prepare('DELETE FROM checkpoints WHERE chat_id = ?').run(chatId)
    this.db.prepare('DELETE FROM turn_file_changes WHERE chat_id = ?').run(chatId)
  }

  addTurnFileChanges(chatId: number, messageUid: string, changes: readonly TurnFileChangeRecord[]): void {
    const insert = this.db.prepare(`
      INSERT INTO turn_file_changes
        (chat_id, message_uid, path, before_blob, before_mode, after_blob, after_mode, doubt, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const now = Date.now()
    this.db.transaction(() => {
      for (const { path, before, after, doubt, source } of changes) {
        insert.run(
          chatId,
          messageUid,
          path,
          before?.blob ?? null,
          before?.mode ?? null,
          after?.blob ?? null,
          after?.mode ?? null,
          doubt ?? null,
          source,
          now,
        )
      }
    })()
  }

  listTurnFileChanges(chatId: number, messageUid: string): TurnFileChangeRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM turn_file_changes WHERE chat_id = ? AND message_uid = ? ORDER BY id')
      .all(chatId, messageUid) as TurnFileChangeRow[]
    return rows.map((row) => ({
      path: row.path,
      before: row.before_blob && row.before_mode ? { blob: row.before_blob, mode: row.before_mode } : null,
      after: row.after_blob && row.after_mode ? { blob: row.after_blob, mode: row.after_mode } : null,
      ...(row.doubt ? { doubt: row.doubt } : {}),
      source: row.source,
    }))
  }

  pruneCheckpoints(chatId: number, keep: number): string[] {
    // Rows ranked beyond the `keep` most-recent ones are evicted.
    const evicted = this.db
      .prepare('SELECT message_uid FROM checkpoints WHERE chat_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?')
      .all(chatId, keep) as Array<{ message_uid: string }>
    if (evicted.length === 0) return []

    const uids = evicted.map((r) => r.message_uid)
    const del = this.db.prepare('DELETE FROM checkpoints WHERE chat_id = ? AND message_uid = ?')
    const delChanges = this.db.prepare('DELETE FROM turn_file_changes WHERE chat_id = ? AND message_uid = ?')
    this.db.transaction((ids: string[]) => {
      for (const id of ids) {
        del.run(chatId, id)
        delChanges.run(chatId, id)
      }
    })(uids)
    return uids
  }

  // ---- Canvas Workflow ----

  createCanvasWorkflow(input: CreateCanvasWorkflowInput): CanvasWorkflow {
    const now = Date.now()
    const result = this.db
      .prepare(
        `
      INSERT INTO canvas_workflows (name, description, workspace_id, nodes, edges, settings, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        input.name,
        input.description ?? null,
        input.workspaceId ?? null,
        JSON.stringify(input.nodes),
        JSON.stringify(input.edges),
        input.settings ? JSON.stringify(input.settings) : null,
        now,
        now,
      )
    const id = Number(result.lastInsertRowid)
    return {
      id,
      name: input.name,
      description: input.description,
      workspaceId: input.workspaceId,
      nodes: input.nodes,
      edges: input.edges,
      settings: input.settings,
      createdAt: now,
      updatedAt: now,
    }
  }

  getCanvasWorkflow(id: number): CanvasWorkflow | null {
    const row = this.db.prepare('SELECT * FROM canvas_workflows WHERE id = ?').get(id) as
      Record<string, unknown> | undefined
    if (!row) return null
    return rowToCanvasWorkflow(row)
  }

  listCanvasWorkflows(workspaceId?: number): CanvasWorkflowListItem[] {
    // The last run is joined in rather than fetched per row: the library view
    // shows run state on every card, and a query per workflow would make the
    // page cost grow with the list. The correlated subquery picks one run id
    // per workflow, so the join stays 1:1.
    const select = `
      SELECT w.*,
             r.id          AS last_run_id,
             r.status      AS last_run_status,
             r.started_at  AS last_run_started_at,
             r.finished_at AS last_run_finished_at
      FROM canvas_workflows w
      LEFT JOIN canvas_workflow_runs r
        ON r.id = (
          SELECT id FROM canvas_workflow_runs
          WHERE workflow_id = w.id AND parent_run_id IS NULL
          ORDER BY started_at DESC, id DESC
          LIMIT 1
        )
    `
    let rows: Array<Record<string, unknown>>
    if (workspaceId !== undefined) {
      rows = this.db
        .prepare(`${select} WHERE w.workspace_id = ? OR w.workspace_id IS NULL ORDER BY w.created_at DESC`)
        .all(workspaceId) as Array<Record<string, unknown>>
    } else {
      rows = this.db.prepare(`${select} ORDER BY w.created_at DESC`).all() as Array<Record<string, unknown>>
    }
    return rows.map((row) => {
      const workflow = rowToCanvasWorkflow(row) as CanvasWorkflowListItem
      if (row.last_run_id != null) {
        workflow.lastRun = {
          id: row.last_run_id as number,
          status: row.last_run_status as CanvasWorkflowLastRun['status'],
          startedAt: row.last_run_started_at as number,
          finishedAt: (row.last_run_finished_at as number) || undefined,
        }
      }
      return workflow
    })
  }

  updateCanvasWorkflow(id: number, updates: UpdateCanvasWorkflowInput): void {
    const fields: string[] = []
    const values: unknown[] = []
    if (updates.name !== undefined) {
      fields.push('name = ?')
      values.push(updates.name)
    }
    if (updates.description !== undefined) {
      fields.push('description = ?')
      values.push(updates.description)
    }
    if (updates.nodes !== undefined) {
      fields.push('nodes = ?')
      values.push(JSON.stringify(updates.nodes))
    }
    if (updates.edges !== undefined) {
      fields.push('edges = ?')
      values.push(JSON.stringify(updates.edges))
    }
    if (updates.settings !== undefined) {
      fields.push('settings = ?')
      values.push(JSON.stringify(updates.settings))
    }
    fields.push('updated_at = ?')
    values.push(Date.now())
    values.push(id)
    this.db.prepare(`UPDATE canvas_workflows SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  }

  deleteCanvasWorkflow(id: number): void {
    this.db.prepare('DELETE FROM canvas_workflows WHERE id = ?').run(id)
  }

  createCanvasRun(workflowId: number, options?: CreateCanvasRunOptions): number {
    const result = this.db
      .prepare(
        `INSERT INTO canvas_workflow_runs (workflow_id, status, started_at, parent_run_id, iteration, trigger)
       VALUES (?, 'running', ?, ?, ?, ?)`,
      )
      .run(workflowId, Date.now(), options?.parentRunId ?? null, options?.iteration ?? null, options?.trigger ?? null)
    return Number(result.lastInsertRowid)
  }

  updateCanvasRunStatus(
    runId: number,
    status: 'success' | 'error',
    data?: { outputs?: Record<string, string>; error?: string },
  ): void {
    this.db
      .prepare('UPDATE canvas_workflow_runs SET status = ?, finished_at = ?, outputs = ?, error = ? WHERE id = ?')
      .run(status, Date.now(), data?.outputs ? JSON.stringify(data.outputs) : null, data?.error ?? null, runId)
  }

  getCanvasRun(runId: number): CanvasWorkflowRun | null {
    const run = this.db.prepare('SELECT * FROM canvas_workflow_runs WHERE id = ?').get(runId) as
      Record<string, unknown> | undefined
    if (!run) return null
    const nodeResults = this.getCanvasNodeResults(runId)
    return {
      id: run.id as number,
      workflowId: run.workflow_id as number,
      status: run.status as CanvasWorkflowRun['status'],
      error: (run.error as string) || undefined,
      startedAt: run.started_at as number,
      finishedAt: (run.finished_at as number) || undefined,
      outputs: run.outputs ? JSON.parse(run.outputs as string) : undefined,
      nodeResults,
      parentRunId: (run.parent_run_id as number | null) ?? undefined,
      iteration: (run.iteration as number | null) ?? undefined,
      trigger: (run.trigger as CanvasWorkflowRun['trigger'] | null) ?? undefined,
    }
  }

  listCanvasRuns(workflowId: number, limit: number = 20): CanvasWorkflowRun[] {
    const rows = this.db
      .prepare(
        'SELECT id FROM canvas_workflow_runs WHERE workflow_id = ? AND parent_run_id IS NULL ORDER BY started_at DESC LIMIT ?',
      )
      .all(workflowId, limit) as Array<{ id: number }>
    return rows.map((row) => this.getCanvasRun(row.id)!).filter(Boolean)
  }

  listRecentCanvasRuns(limit: number) {
    return this.db
      .prepare(
        'SELECT id, workflow_id AS workflowId, started_at AS startedAt, status FROM canvas_workflow_runs WHERE parent_run_id IS NULL ORDER BY started_at DESC, id DESC LIMIT ?',
      )
      .all(limit) as Array<Pick<CanvasWorkflowRun, 'id' | 'workflowId' | 'startedAt' | 'status'>>
  }

  listCanvasChildRuns(parentRunId: number): CanvasWorkflowRun[] {
    const rows = this.db
      .prepare('SELECT id FROM canvas_workflow_runs WHERE parent_run_id = ? ORDER BY iteration ASC, id ASC')
      .all(parentRunId) as Array<{ id: number }>
    return rows.map((row) => this.getCanvasRun(row.id)!).filter(Boolean)
  }

  updateCanvasNodeResult(runId: number, nodeId: string, result: NodeResultUpdate): void {
    this.db
      .prepare(
        `
      INSERT INTO canvas_node_results (run_id, node_id, status, output, error, started_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id, node_id) DO UPDATE SET
        status = excluded.status,
        output = COALESCE(excluded.output, canvas_node_results.output),
        error = COALESCE(excluded.error, canvas_node_results.error),
        started_at = COALESCE(excluded.started_at, canvas_node_results.started_at),
        finished_at = excluded.finished_at
    `,
      )
      .run(
        runId,
        nodeId,
        result.status,
        result.output ?? null,
        result.error ?? null,
        result.startedAt ?? null,
        result.finishedAt ?? null,
      )
  }

  getCanvasNodeResults(runId: number): NodeResult[] {
    const rows = this.db.prepare('SELECT * FROM canvas_node_results WHERE run_id = ?').all(runId) as Array<
      Record<string, unknown>
    >
    return rows.map((row) => ({
      nodeId: row.node_id as string,
      status: row.status as NodeResult['status'],
      output: (row.output as string) || undefined,
      error: (row.error as string) || undefined,
      startedAt: (row.started_at as number) || undefined,
      finishedAt: (row.finished_at as number) || undefined,
    }))
  }

  // ---- Project & Workspace ----

  createProject(input: CreateProjectInput): Project {
    const now = Date.now()
    const result = this.db
      .prepare('INSERT INTO projects (name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(input.name, input.rootPath, now, now)
    return {
      id: Number(result.lastInsertRowid),
      name: input.name,
      rootPath: input.rootPath,
      createdAt: now,
      updatedAt: now,
      pinnedAt: null,
    }
  }

  importProjectWorkspace(
    projectInput: CreateProjectInput,
    workspaceInput: CreateWorkspaceInput,
  ): { project: Project; workspace: Workspace } {
    return this.transaction(() => {
      const rootPath = resolve(projectInput.rootPath)
      const worktreePath = resolve(workspaceInput.worktreePath)
      const project =
        this.listProjects().find((entry) => resolve(entry.rootPath) === rootPath) ??
        this.createProject({ ...projectInput, rootPath })
      const workspace =
        this.listWorkspaces(project.id).find((entry) => resolve(entry.worktreePath) === worktreePath) ??
        this.createWorkspace(project.id, { ...workspaceInput, worktreePath })
      return { project, workspace }
    })
  }

  getProject(id: number): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? rowToProject(row) : null
  }

  listProjects(): Project[] {
    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY pinned_at IS NULL, pinned_at ASC, updated_at DESC')
      .all() as Array<Record<string, unknown>>
    return rows.map(rowToProject)
  }

  setProjectPinned(id: number, pinned: boolean): Project | null {
    // Pinning again keeps the original time, so re-pinning doesn't reshuffle the pinned ones.
    if (pinned) {
      this.db.prepare('UPDATE projects SET pinned_at = COALESCE(pinned_at, ?) WHERE id = ?').run(Date.now(), id)
    } else {
      this.db.prepare('UPDATE projects SET pinned_at = NULL WHERE id = ?').run(id)
    }
    return this.getProject(id)
  }

  deleteProject(id: number): void {
    if (this.listWorkspaces(id).some((w) => this.coordinators.usesWorkspace(w.id)))
      throw new CoordinatorError('workspace_in_use')
    this.db.prepare('DELETE FROM workspaces WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
  }

  createWorkspace(projectId: number, input: CreateWorkspaceInput): Workspace {
    const now = Date.now()
    const result = this.db
      .prepare(
        'INSERT INTO workspaces (project_id, name, branch_name, worktree_path, origin_chat_id, name_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        projectId,
        input.name,
        input.branchName,
        input.worktreePath,
        input.originChatId ?? null,
        input.nameSource ?? 'user',
        now,
        now,
      )
    emitProjectTreeEvent({ type: 'tree_changed', projectId })
    return {
      id: Number(result.lastInsertRowid),
      projectId,
      name: input.name,
      branchName: input.branchName,
      worktreePath: input.worktreePath,
      originChatId: input.originChatId ?? null,
      nameSource: input.nameSource ?? 'user',
      createdAt: now,
      updatedAt: now,
    }
  }

  getWorkspace(id: number): Workspace | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? rowToWorkspace(row) : null
  }

  getWorkspaceByPath(worktreePath: string): Workspace | null {
    const trimmed = worktreePath.replace(/[\\/]+$/, '')
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE worktree_path IN (?, ?) ORDER BY id LIMIT 1')
      .get(trimmed, `${trimmed}/`) as Record<string, unknown> | undefined
    return row ? rowToWorkspace(row) : null
  }

  replacePlaceholderWorkspaceName(id: number, name: string, branchName: string): boolean {
    const result = this.db
      .prepare(
        "UPDATE workspaces SET name = ?, branch_name = ?, name_source = 'auto', updated_at = ? WHERE id = ? AND name_source = 'placeholder'",
      )
      .run(name, branchName, Date.now(), id)
    if (result.changes === 0) return false
    const row = this.db.prepare('SELECT project_id FROM workspaces WHERE id = ?').get(id) as
      { project_id: number } | undefined
    if (row) emitProjectTreeEvent({ type: 'tree_changed', projectId: row.project_id })
    return true
  }

  listWorkspaces(projectId: number): Workspace[] {
    const rows = this.db
      .prepare('SELECT * FROM workspaces WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as Array<Record<string, unknown>>
    return rows.map(rowToWorkspace)
  }

  setWorkspaceOriginChat(id: number, chatId: number): void {
    this.db.prepare('UPDATE workspaces SET origin_chat_id = ?, updated_at = ? WHERE id = ?').run(chatId, Date.now(), id)
  }

  deleteWorkspace(id: number): void {
    if (this.coordinators.usesWorkspace(id)) throw new CoordinatorError('workspace_in_use')
    const row = this.db.prepare('SELECT project_id FROM workspaces WHERE id = ?').get(id) as
      { project_id: number } | undefined
    this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id)
    if (row) emitProjectTreeEvent({ type: 'tree_changed', projectId: row.project_id })
  }

  // ---- Channel: Agents ----

  createAgent(input: CreateAgentInput): Agent {
    return this.db.transaction(() => {
      const result = this.db
        .prepare(
          'INSERT INTO agents (name, provider, model, instructions, permission_mode, thinking_level, can_delegate, hidden, env, created_at, avatar_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          input.name,
          input.provider,
          input.model,
          input.instructions ?? '',
          input.permissionMode ?? '',
          input.thinkingLevel ?? '',
          input.canDelegate ? 1 : 0,
          input.hidden ? 1 : 0,
          JSON.stringify(input.env ?? []),
          Date.now(),
          input.avatarId ?? null,
        )
      const id = Number(result.lastInsertRowid)
      this.saveBotModels(id, input)
      return this.getAgent(id)!
    })()
  }

  private saveBotModels(id: number, input: UpdateAgentInput) {
    if (input.workerModel === undefined && input.backgroundModel === undefined) return
    const key = 'bot:models:' + id
    const current = this.get<Pick<Agent, 'workerModel' | 'backgroundModel'>>(key)
    const workerModel = input.workerModel ?? current?.workerModel
    const backgroundModel = input.backgroundModel ?? current?.backgroundModel
    if (workerModel || backgroundModel) this.set(key, { workerModel, backgroundModel })
    else this.delete(key)
  }

  getAgent(id: number): Agent | null {
    const row = this.db.prepare(AGENT_SELECT + ' WHERE a.id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) return null
    return rowToAgent(row)
  }

  getAgentByName(name: string): Agent | null {
    const row = this.db.prepare(AGENT_SELECT + ' WHERE a.name = ?').get(name) as Record<string, unknown> | undefined
    if (!row) return null
    return rowToAgent(row)
  }

  listAgents(): Agent[] {
    const rows = this.db.prepare(AGENT_SELECT + ' ORDER BY a.name ASC').all() as Array<Record<string, unknown>>
    return rows.map(rowToAgent)
  }

  updateAgent(id: number, updates: UpdateAgentInput): void {
    // A new provider never resumes the old one's native sessions: every chat
    // remembers which provider opened its session and hands over on its next
    // turn (chat-flow.ts). Private workers keep the provider they started with.
    const fields: string[] = []
    const values: unknown[] = []
    if (updates.name !== undefined) {
      fields.push('name = ?')
      values.push(updates.name)
    }
    if (updates.provider !== undefined) {
      fields.push('provider = ?')
      values.push(updates.provider)
    }
    if (updates.avatarId !== undefined) {
      fields.push('avatar_id = ?')
      values.push(updates.avatarId)
    }
    if (updates.model !== undefined) {
      fields.push('model = ?')
      values.push(updates.model)
    }
    if (updates.instructions !== undefined) {
      fields.push('instructions = ?')
      values.push(updates.instructions)
    }
    if (updates.permissionMode !== undefined) {
      fields.push('permission_mode = ?')
      values.push(updates.permissionMode)
    }
    if (updates.thinkingLevel !== undefined) {
      fields.push('thinking_level = ?')
      values.push(updates.thinkingLevel)
    }
    if (updates.canDelegate !== undefined) {
      fields.push('can_delegate = ?')
      values.push(updates.canDelegate ? 1 : 0)
    }
    if (updates.env !== undefined) {
      fields.push('env = ?')
      values.push(JSON.stringify(updates.env))
    }
    this.db.transaction(() => {
      if (fields.length) this.db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
      if ((updates.workerModel !== undefined || updates.backgroundModel !== undefined) && this.getAgent(id)) {
        this.saveBotModels(id, updates)
      }
    })()
  }

  deleteAgent(id: number): void {
    if (this.coordinators.usesBot(id))
      throw new CoordinatorError('bot_in_use', 409, 'This bot has a private conversation or assigned threads.')
    this.db.transaction(() => {
      for (const chat of this.listScopedChats({ agentId: id })) this.closeScopedChat(chat.id)
      this.db.prepare('DELETE FROM channel_members WHERE agent_id=?').run(id)
      this.db.prepare('UPDATE channel_threads SET owner_agent_id=NULL WHERE owner_agent_id=?').run(id)
      this.db.prepare('DELETE FROM agents WHERE id = ?').run(id)
      this.delete('bot:models:' + id)
    })()
  }

  // ---- Channel: Channels ----

  createChannel(input: CreateChannelInput): Channel {
    const now = Date.now()
    const result = this.db
      .prepare('INSERT INTO channels (project_id, name, description, created_at) VALUES (?, ?, ?, ?)')
      .run(input.projectId ?? null, input.name, input.description ?? '', now)
    return this.getChannel(result.lastInsertRowid as number)!
  }

  getChannel(id: number): Channel | null {
    const row = this.db.prepare('SELECT * FROM channels WHERE id = ? AND archived_at IS NULL').get(id) as
      Record<string, unknown> | undefined
    if (!row) return null
    return {
      id: row.id as number,
      projectId: row.project_id as number | null,
      name: row.name as string,
      description: row.description as string,
      createdAt: row.created_at as number,
    }
  }

  listChannels(projectId?: number | null, archived = false): Channel[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM channels WHERE (archived_at IS NOT NULL) = ?
       AND (? OR project_id IS ?) ORDER BY created_at ASC`,
      )
      .all(Number(archived), Number(projectId === undefined), projectId ?? null) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      id: row.id as number,
      projectId: row.project_id as number | null,
      name: row.name as string,
      description: row.description as string,
      createdAt: row.created_at as number,
    }))
  }

  setChannelArchived(id: number, archived: boolean): boolean {
    return (
      this.db.prepare('UPDATE channels SET archived_at = ? WHERE id = ?').run(archived ? Date.now() : null, id)
        .changes > 0
    )
  }

  // ---- Channel: Members ----

  addMember(channelId: number, agentId: number): ChannelMember {
    const now = Date.now()
    const result = this.db
      .prepare('INSERT OR IGNORE INTO channel_members (channel_id, agent_id, joined_at) VALUES (?, ?, ?)')
      .run(channelId, agentId, now)
    if (result.changes === 0) {
      // Already exists — return the existing row
      const row = this.db
        .prepare('SELECT * FROM channel_members WHERE channel_id = ? AND agent_id = ?')
        .get(channelId, agentId) as Record<string, unknown>
      return {
        id: row.id as number,
        channelId: row.channel_id as number,
        agentId: row.agent_id as number,
        joinedAt: row.joined_at as number,
      }
    }
    return {
      id: result.lastInsertRowid as number,
      channelId,
      agentId,
      joinedAt: now,
    }
  }

  removeMember(channelId: number, agentId: number): void {
    this.db
      .transaction(() => {
        this.db.prepare('DELETE FROM channel_members WHERE channel_id=? AND agent_id=?').run(channelId, agentId)
        for (const chat of this.listScopedChats({ agentId })) {
          if (
            (chat.scopeKind === 'app' && chat.scopeKey === String(channelId)) ||
            (chat.scopeKind === 'thread' && this.getThread(Number(chat.scopeKey))?.channelId === channelId)
          )
            this.closeScopedChat(chat.id)
        }
        this.releaseThreadsOwnedBy(channelId, agentId)
      })
      .immediate()
  }

  listMembers(channelId: number): ChannelMember[] {
    const rows = this.db
      .prepare('SELECT * FROM channel_members WHERE channel_id = ? ORDER BY joined_at ASC')
      .all(channelId) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      id: row.id as number,
      channelId: row.channel_id as number,
      agentId: row.agent_id as number,
      joinedAt: row.joined_at as number,
    }))
  }

  // ---- Channel: Messages ----

  createMessage(input: CreateMessageInput, purpose: 'post' | 'thread-brief' = 'post'): ChannelMessage {
    return this.db
      .transaction(() => {
        const message = this.insertChannelMessage(input)
        this.routeStream(message, purpose)
        return message
      })
      .immediate()
  }

  private insertChannelMessage(input: CreateMessageInput): ChannelMessage {
    const now = Date.now()
    const result = this.db
      .prepare(
        'INSERT INTO channel_messages (channel_id, thread_root_id, sender_type, sender_id, sender_name, content, sender_chat_id, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.channelId,
        input.threadRootId ?? null,
        input.senderType,
        input.senderId ?? null,
        input.senderName,
        input.content,
        input.senderChatId ?? null,
        input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null,
        now,
      )
    const id = result.lastInsertRowid as number
    // Update thread root reply_count and last_reply_at if this is a reply
    if (input.threadRootId) {
      this.db
        .prepare('UPDATE channel_messages SET reply_count = reply_count + 1, last_reply_at = ? WHERE id = ?')
        .run(now, input.threadRootId)
      this.db
        .prepare('UPDATE channel_threads SET updated_at = ? WHERE root_message_id = ?')
        .run(now, input.threadRootId)
    }
    return {
      id,
      channelId: input.channelId,
      threadRootId: input.threadRootId ?? null,
      senderType: input.senderType,
      senderId: input.senderId ?? null,
      senderName: input.senderName,
      content: input.content,
      replyCount: 0,
      lastReplyAt: null,
      senderChatId: input.senderChatId ?? null,
      attachments: input.attachments ?? [],
      createdAt: now,
    }
  }

  private rowToChannelMessage(row: Record<string, unknown>): ChannelMessage {
    return {
      id: row.id as number,
      channelId: row.channel_id as number,
      threadRootId: row.thread_root_id as number | null,
      senderType: row.sender_type as MessageSenderType,
      senderId: row.sender_id as number | null,
      senderName: row.sender_name as string,
      content: row.content as string,
      replyCount: row.reply_count as number,
      lastReplyAt: row.last_reply_at as number | null,
      senderChatId: (row.sender_chat_id as number | null) ?? null,
      attachments: parseChannelAttachments(row.attachments),
      createdAt: row.created_at as number,
    }
  }

  listMessages(
    channelId: number,
    opts?: { before?: number; limit?: number },
  ): { messages: ChannelMessage[]; hasMore: boolean } {
    const limit = opts?.limit ?? 50
    const fetchLimit = limit + 1 // fetch one extra to determine hasMore
    let rows: Array<Record<string, unknown>>
    if (opts?.before) {
      rows = this.db
        .prepare(
          'SELECT * FROM channel_messages WHERE channel_id = ? AND thread_root_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?',
        )
        .all(channelId, opts.before, fetchLimit) as Array<Record<string, unknown>>
    } else {
      // No cursor: fetch the latest N messages
      rows = this.db
        .prepare(
          'SELECT * FROM channel_messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY id DESC LIMIT ?',
        )
        .all(channelId, fetchLimit) as Array<Record<string, unknown>>
    }
    const hasMore = rows.length > limit
    if (hasMore) rows = rows.slice(0, limit)
    // Reverse to get ascending order for display
    rows.reverse()
    return { messages: rows.map((row) => this.rowToChannelMessage(row)), hasMore }
  }

  listThreadReplies(threadRootId: number): ChannelMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM channel_messages WHERE thread_root_id = ? ORDER BY id ASC')
      .all(threadRootId) as Array<Record<string, unknown>>
    return rows.map((row) => this.rowToChannelMessage(row))
  }

  getChannelMessage(id: number): ChannelMessage | null {
    const row = this.db.prepare('SELECT * FROM channel_messages WHERE id = ?').get(id) as
      Record<string, unknown> | undefined
    return row ? this.rowToChannelMessage(row) : null
  }

  // ---- Channel: Threads ----

  private rowToChannelThread(row: Record<string, unknown>): ChannelThread {
    return {
      rootMessageId: row.root_message_id as number,
      separateDirectory: !!row.separate_directory,
      workspaceId: row.workspace_id as number | null,
      channelId: row.channel_id as number,
      ownerAgentId: (row.owner_agent_id as number | null) ?? null,
      status: row.status as ChannelThreadStatus,
      summary: (row.summary as string) ?? '',
      createdByType: row.created_by_type as 'human' | 'agent',
      createdById: (row.created_by_id as number | null) ?? null,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    }
  }

  getThread(rootMessageId: number): ChannelThread | null {
    const row = this.db.prepare('SELECT * FROM channel_threads WHERE root_message_id = ?').get(rootMessageId) as
      Record<string, unknown> | undefined
    return row ? this.rowToChannelThread(row) : null
  }

  listThreads(channelId: number, opts?: { limit?: number }): ChannelThread[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM channel_threads WHERE channel_id = ? ORDER BY updated_at DESC, root_message_id DESC LIMIT ?',
      )
      .all(channelId, opts?.limit ?? 200) as Array<Record<string, unknown>>
    return rows.map((row) => this.rowToChannelThread(row))
  }

  ensureThread(input: {
    rootMessageId: number
    channelId: number
    ownerAgentId: number | null
    createdByType: 'human' | 'agent'
    createdById?: number | null
  }): ChannelThread {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT OR IGNORE INTO channel_threads
           (root_message_id, channel_id, owner_agent_id, status, summary, created_by_type, created_by_id, created_at, updated_at)
         VALUES (?, ?, ?, 'open', '', ?, ?, ?, ?)`,
      )
      .run(
        input.rootMessageId,
        input.channelId,
        input.ownerAgentId,
        input.createdByType,
        input.createdById ?? null,
        now,
        now,
      )
    return this.getThread(input.rootMessageId)!
  }

  claimThread(rootMessageId: number, agentId: number): ChannelThread | null {
    return this.db
      .transaction(() => {
        this.db
          .prepare(
            'UPDATE channel_threads SET owner_agent_id=?,updated_at=? WHERE root_message_id=? AND owner_agent_id IS NULL',
          )
          .run(agentId, Date.now(), rootMessageId)
        this.db
          .prepare(
            `UPDATE agent_inbox SET state='cancelled',reason='thread_claimed',updated_at=?
        WHERE thread_root=? AND routed_as='ownerless' AND state='pending'`,
          )
          .run(Date.now(), rootMessageId)
        return this.getThread(rootMessageId)
      })
      .immediate()
  }

  updateThread(
    rootMessageId: number,
    updates: {
      separateDirectory?: boolean
      workspaceId?: number
      status?: ChannelThreadStatus
      summary?: string
      ownerAgentId?: number | null
    },
  ): ChannelThread | null {
    const sets: string[] = []
    const values: unknown[] = []
    if (updates.separateDirectory !== undefined) {
      sets.push('separate_directory = ?')
      values.push(Number(updates.separateDirectory))
    }
    if (updates.workspaceId !== undefined) {
      sets.push('workspace_id = ?')
      values.push(updates.workspaceId)
    }
    if (updates.status !== undefined) {
      sets.push('status = ?')
      values.push(updates.status)
    }
    if (updates.summary !== undefined) {
      sets.push('summary = ?')
      values.push(updates.summary)
    }
    if (updates.ownerAgentId !== undefined) {
      sets.push('owner_agent_id = ?')
      values.push(updates.ownerAgentId)
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?')
      values.push(Date.now())
      this.db
        .prepare(`UPDATE channel_threads SET ${sets.join(', ')} WHERE root_message_id = ?`)
        .run(...values, rootMessageId)
    }
    return this.getThread(rootMessageId)
  }

  releaseThreadsOwnedBy(channelId: number, agentId: number): void {
    this.db
      .prepare(
        'UPDATE channel_threads SET owner_agent_id = NULL, updated_at = ? WHERE channel_id = ? AND owner_agent_id = ?',
      )
      .run(Date.now(), channelId, agentId)
  }

  // ---- Project tasks (local Linear) ----

  taskCreate(input: CreateProjectTaskInput): Task {
    const now = Date.now()
    const tx = this.db.transaction((): number => {
      const { n } = this.db
        .prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tasks WHERE project_id = ?')
        .get(input.projectId) as { n: number }
      const res = this.db
        .prepare(
          `INSERT INTO tasks (
             project_id, number, title, title_source, description, attachments, workspace_mode, priority,
             assigned_agent_id, parent_task_id, source_channel_id, source_chat_id, source_message_id,
             blocked_by, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.projectId,
          n,
          input.title,
          input.titleSource === 'auto' ? 'auto' : 'user',
          input.description ?? '',
          input.attachments?.length ? JSON.stringify(input.attachments) : null,
          input.workspaceMode === 'shared' ? 'shared' : null,
          input.priority ?? 0,
          input.assignedAgentId ?? null,
          input.parentTaskId ?? null,
          input.sourceChannelId ?? null,
          input.sourceChatId ?? null,
          input.sourceMessageId ?? null,
          input.blockedBy?.length ? JSON.stringify(input.blockedBy) : null,
          input.createdBy ?? 'human',
          now,
          now,
        )
      const id = res.lastInsertRowid as number
      if (input.labelIds?.length) this.setTaskLabelsInternal(id, input.labelIds)
      const actorType = input.createdBy === 'agent' ? ('agent' as const) : ('human' as const)
      this.appendActivityInternal(
        id,
        {
          kind: 'system',
          actorType,
          actorId: input.actorId ?? null,
          actorName: input.actorName ?? actorType,
          body: 'created this task',
          meta: { event: 'task.created' },
        },
        now,
      )
      return id
    })
    return this.taskGet(tx())!
  }

  taskGet(id: number): Task | null {
    const row = this.db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.id = ?`).get(id) as
      Record<string, unknown> | undefined
    return row ? this.rowToTask(row) : null
  }

  taskGetByNumber(projectId: number, number: number): Task | null {
    const row = this.db
      .prepare(`SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.project_id = ? AND t.number = ?`)
      .get(projectId, number) as Record<string, unknown> | undefined
    return row ? this.rowToTask(row) : null
  }

  /**
   * Reverse of `tasks.workspace_id`: which task (if any) owns this worktree.
   * Dispatch cuts one worktree per task, so at most one row matches; `LIMIT 1`
   * is a guard against stale rows left by a half-finished cleanup rather than a
   * real one-to-many.
   */
  taskGetByWorkspace(workspaceId: number): Task | null {
    const row = this.db
      // A shared-mode task runs in a workspace it does not own (the project's main one, say).
      .prepare(
        `SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.workspace_id = ? AND t.workspace_mode IS NOT 'shared' ORDER BY t.id DESC LIMIT 1`,
      )
      .get(workspaceId) as Record<string, unknown> | undefined
    return row ? this.rowToTask(row) : null
  }

  taskGetByConversation(chatId: number): Task | null {
    const row = this.db
      .prepare(
        `SELECT ${TASK_COLUMNS} FROM tasks t JOIN chats c ON c.id = t.execution_chat_id
        WHERE t.execution_chat_id = ? AND c.scope_kind IS NULL LIMIT 1`,
      )
      .get(chatId) as Record<string, unknown> | undefined
    return row ? this.rowToTask(row) : null
  }

  taskList(query: ListTasksQuery): TaskListItem[] {
    const where: string[] = ['1 = 1']
    const args: unknown[] = []
    if (query.projectId !== undefined) {
      where.push('t.project_id = ?')
      args.push(query.projectId)
    }
    // Archived tasks are hidden unless explicitly requested (keeps the board —
    // and list_project_tasks — focused on live work).
    if (!query.includeArchived) {
      where.push('t.archived_at IS NULL')
    }
    if (query.status !== undefined) {
      where.push('t.status = ?')
      args.push(query.status)
    }
    if (query.assignedAgentId !== undefined) {
      where.push('t.assigned_agent_id = ?')
      args.push(query.assignedAgentId)
    }
    if (query.priority !== undefined) {
      where.push('t.priority = ?')
      args.push(query.priority)
    }
    const join = query.labelId !== undefined ? 'JOIN task_labels tl ON tl.task_id = t.id' : ''
    if (query.labelId !== undefined) {
      where.push('tl.label_id = ?')
      args.push(query.labelId)
    }
    const rows = this.db
      .prepare(
        `SELECT ${TASK_COLUMNS} FROM tasks t ${join} WHERE ${where.join(' AND ')} ORDER BY t.priority DESC, t.project_id ASC, t.number ASC`,
      )
      .all(...args) as Array<Record<string, unknown>>
    const tasks = rows.map((r) => this.rowToTask(r))
    const labelsByTask = this.taskLabelsForMany(tasks.map((t) => t.id))
    return tasks.map((t) => ({ ...t, labels: labelsByTask.get(t.id) ?? [] }))
  }

  taskDetail(id: number): TaskDetail | null {
    const task = this.taskGet(id)
    if (!task) return null
    const childTasks = this.taskListChildren(id)
    const childLabels = this.taskLabelsForMany(childTasks.map((t) => t.id))
    return {
      ...task,
      labels: this.taskGetLabels(id),
      activity: this.taskListActivity(id),
      surfaces: this.taskSurfaceList(id),
      children: childTasks.map((t) => ({ ...t, labels: childLabels.get(t.id) ?? [] })),
    }
  }

  taskUpdate(id: number, updates: UpdateProjectTaskInput, actor?: TaskActor): Task | null {
    const before = this.taskGet(id)
    if (!before) return null
    const now = Date.now()
    const fields: string[] = ['updated_at = ?']
    const values: unknown[] = [now]
    const set = (col: string, val: unknown) => {
      fields.push(`${col} = ?`)
      values.push(val)
    }
    if (updates.title !== undefined) {
      set('title', updates.title)
      set('title_source', updates.titleSource === 'auto' ? 'auto' : 'user')
    }
    if (updates.description !== undefined) set('description', updates.description)
    if (updates.workspaceMode !== undefined) set('workspace_mode', updates.workspaceMode === 'shared' ? 'shared' : null)
    if (updates.attachments !== undefined)
      set('attachments', updates.attachments.length ? JSON.stringify(updates.attachments) : null)
    if (updates.status !== undefined) set('status', updates.status)
    if (updates.priority !== undefined) set('priority', updates.priority)
    if (updates.assignedAgentId !== undefined) set('assigned_agent_id', updates.assignedAgentId)
    if (updates.parentTaskId !== undefined) set('parent_task_id', updates.parentTaskId)
    if (updates.branchName !== undefined) set('branch_name', updates.branchName)
    if (updates.workspaceId !== undefined) set('workspace_id', updates.workspaceId)
    const reassign =
      updates.assignedAgentId !== undefined &&
      updates.assignedAgentId !== before.assignedAgentId &&
      (before.executionChatId == null ||
        this.getScopedChat(before.executionChatId)?.agentId !== updates.assignedAgentId) &&
      !(before.specStage && updates.assignedAgentId == null && updates.executionChatId === undefined)
    if (updates.executionChatId !== undefined || reassign) set('execution_chat_id', updates.executionChatId ?? null)
    const tx = this.db.transaction(() => {
      if (
        before.executionChatId != null &&
        (reassign || (updates.executionChatId !== undefined && updates.executionChatId !== before.executionChatId))
      ) {
        this.closeScopedChat(before.executionChatId)
      }
      this.db.prepare(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
      if (updates.labelIds !== undefined) this.setTaskLabelsInternal(id, updates.labelIds)
      if (actor) {
        if (updates.status !== undefined && updates.status !== before.status) {
          this.appendActivityInternal(
            id,
            {
              kind: 'status',
              actorType: actor.type,
              actorId: actor.id ?? null,
              actorName: actor.name,
              body: '',
              meta: { from: before.status, to: updates.status },
            },
            now,
          )
        }
        if (updates.assignedAgentId !== undefined && updates.assignedAgentId !== before.assignedAgentId) {
          this.appendActivityInternal(
            id,
            {
              kind: 'assign',
              actorType: actor.type,
              actorId: actor.id ?? null,
              actorName: actor.name,
              body: '',
              meta: { from: before.assignedAgentId, to: updates.assignedAgentId },
            },
            now,
          )
        }
      }
    })
    tx()
    const after = this.taskGet(id)
    if (after) this.emitTaskChange(before, after)
    return after
  }

  onTaskChange(listener: TaskChangeListener): () => void {
    this.taskChangeListeners.add(listener)
    return () => this.taskChangeListeners.delete(listener)
  }

  private emitTaskChange(before: Task, after: Task): void {
    for (const listener of this.taskChangeListeners) {
      try {
        listener(before, after)
      } catch (err) {
        console.warn(`[Storage] task change listener failed for task ${after.id}:`, err)
      }
    }
  }

  taskReplaceAutoTitle(id: number, placeholder: string, title: string): boolean {
    // Compare-and-set: a title edited (or the task removed) meanwhile wins.
    const res = this.db
      .prepare(`UPDATE tasks SET title = ?, updated_at = ? WHERE id = ? AND title_source = 'auto' AND title = ?`)
      .run(title, Date.now(), id, placeholder)
    return res.changes > 0
  }

  taskSetArchived(id: number, archived: boolean, actor?: TaskActor): Task | null {
    const before = this.taskGet(id)
    if (!before) return null
    const now = Date.now()
    const changed: Task[] = []
    const tx = this.db.transaction(() => {
      // Both follow the subtree atomically. Archiving stamps every not-yet-archived
      // descendant with the same time; restoring brings back exactly the ones
      // carrying the task's own stamp, so a descendant archived on its own
      // before (a different stamp) stays archived.
      const subtree = `
        WITH RECURSIVE subtree(id) AS (
          SELECT id FROM tasks WHERE id = ?
          UNION
          SELECT t.id FROM tasks t JOIN subtree s ON t.parent_task_id = s.id
        )
        SELECT id FROM tasks WHERE id IN (SELECT id FROM subtree)`
      const targets = archived
        ? (this.db.prepare(`${subtree} AND archived_at IS NULL`).all(id) as Array<{ id: number }>)
        : before.archivedAt != null
          ? (this.db.prepare(`${subtree} AND archived_at = ?`).all(id, before.archivedAt) as Array<{ id: number }>)
          : []
      const update = this.db.prepare('UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?')
      for (const target of targets) {
        const previous = this.taskGet(target.id)
        if (previous) changed.push(previous)
        update.run(archived ? now : null, now, target.id)
        this.appendActivityInternal(
          target.id,
          {
            kind: 'system',
            actorType: actor?.type ?? 'human',
            actorId: actor?.id ?? null,
            actorName: actor?.name ?? 'You',
            body: archived ? 'archived this task' : 'unarchived this task',
            meta: { event: archived ? 'task.archived' : 'task.unarchived' },
          },
          now,
        )
      }
    })
    tx()
    for (const previous of changed) {
      const after = this.taskGet(previous.id)
      if (after) this.emitTaskChange(previous, after)
    }
    return this.taskGet(id)
  }

  taskAppendActivity(taskId: number, entry: TaskActivityInput): TaskActivity {
    return this.appendActivityInternal(taskId, entry, Date.now())
  }

  taskListActivity(taskId: number): TaskActivity[] {
    const rows = this.db
      .prepare('SELECT * FROM task_activity WHERE task_id = ? ORDER BY created_at ASC, id ASC')
      .all(taskId) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToActivity(r))
  }

  taskGetActivity(taskId: number, activityId: number): TaskActivity | null {
    const row = this.db.prepare('SELECT * FROM task_activity WHERE task_id = ? AND id = ?').get(taskId, activityId) as
      Record<string, unknown> | undefined
    return row ? this.rowToActivity(row) : null
  }

  taskUpdateActivityMeta(
    taskId: number,
    activityId: number,
    meta: Record<string, unknown> | null,
  ): TaskActivity | null {
    this.db
      .prepare('UPDATE task_activity SET meta = ? WHERE task_id = ? AND id = ?')
      .run(meta ? JSON.stringify(meta) : null, taskId, activityId)
    return this.taskGetActivity(taskId, activityId)
  }

  // ---- External surfaces (design.md §7) ----

  private rowToSurface(row: Record<string, unknown>): TaskSurface {
    const metaRaw = row.meta as string | null
    return {
      id: row.id as number,
      taskId: row.task_id as number,
      kind: row.kind as TaskSurfaceKind,
      externalId: row.external_id as string,
      url: (row.url as string | null) ?? null,
      meta: metaRaw ? (JSON.parse(metaRaw) as Record<string, unknown>) : null,
      createdAt: row.created_at as number,
    }
  }

  taskSurfaceList(taskId: number): TaskSurface[] {
    const rows = this.db
      .prepare('SELECT * FROM task_surfaces WHERE task_id = ? ORDER BY created_at ASC, id ASC')
      .all(taskId) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToSurface(r))
  }

  taskSurfaceFind(kind: TaskSurfaceKind, externalId: string): TaskSurface | null {
    const row = this.db
      .prepare('SELECT * FROM task_surfaces WHERE kind = ? AND external_id = ?')
      .get(kind, externalId) as Record<string, unknown> | undefined
    return row ? this.rowToSurface(row) : null
  }

  taskSurfaceUpsert(input: TaskSurfaceInput): TaskSurface {
    const existing = this.taskSurfaceFind(input.kind, input.externalId)
    if (existing) {
      const meta = { ...(existing.meta ?? {}), ...(input.meta ?? {}) }
      this.db
        .prepare('UPDATE task_surfaces SET task_id = ?, url = COALESCE(?, url), meta = ? WHERE id = ?')
        .run(input.taskId, input.url ?? null, JSON.stringify(meta), existing.id)
      return this.taskSurfaceFind(input.kind, input.externalId) as TaskSurface
    }
    const res = this.db
      .prepare(
        `INSERT INTO task_surfaces (task_id, kind, external_id, url, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.kind,
        input.externalId,
        input.url ?? null,
        input.meta != null ? JSON.stringify(input.meta) : null,
        Date.now(),
      )
    return (
      this.taskSurfaceFind(input.kind, input.externalId) ?? {
        id: res.lastInsertRowid as number,
        taskId: input.taskId,
        kind: input.kind,
        externalId: input.externalId,
        url: input.url ?? null,
        meta: input.meta ?? null,
        createdAt: Date.now(),
      }
    )
  }

  taskSurfaceDelete(id: number): void {
    this.db.prepare('DELETE FROM task_surfaces WHERE id = ?').run(id)
  }

  private rowToPending(row: Record<string, unknown>): SurfacePending {
    return {
      approvalId: row.approval_id as string,
      taskId: row.task_id as number,
      chatId: row.chat_id as number,
      surfaceKind: row.surface_kind as SurfacePending['surfaceKind'],
      surfaceRef: row.surface_ref as string,
      toolName: row.tool_name as string,
      input: JSON.parse((row.input as string) || '{}') as Record<string, unknown>,
      createdAt: row.created_at as number,
    }
  }

  surfacePendingUpsert(entry: SurfacePending): void {
    this.db
      .prepare(
        `INSERT INTO surface_pending (approval_id, task_id, chat_id, surface_kind, surface_ref, tool_name, input, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(approval_id) DO UPDATE SET task_id = excluded.task_id, chat_id = excluded.chat_id,
           surface_kind = excluded.surface_kind, surface_ref = excluded.surface_ref,
           tool_name = excluded.tool_name, input = excluded.input`,
      )
      .run(
        entry.approvalId,
        entry.taskId,
        entry.chatId,
        entry.surfaceKind,
        entry.surfaceRef,
        entry.toolName,
        JSON.stringify(entry.input ?? {}),
        entry.createdAt,
      )
  }

  surfacePendingGet(approvalId: string): SurfacePending | null {
    const row = this.db.prepare('SELECT * FROM surface_pending WHERE approval_id = ?').get(approvalId) as
      Record<string, unknown> | undefined
    return row ? this.rowToPending(row) : null
  }

  surfacePendingListByTask(taskId: number): SurfacePending[] {
    const rows = this.db
      .prepare('SELECT * FROM surface_pending WHERE task_id = ? ORDER BY created_at ASC')
      .all(taskId) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToPending(r))
  }

  surfacePendingDelete(approvalId: string): void {
    this.db.prepare('DELETE FROM surface_pending WHERE approval_id = ?').run(approvalId)
  }

  surfacePendingDeleteByChat(chatId: number): void {
    this.db.prepare('DELETE FROM surface_pending WHERE chat_id = ?').run(chatId)
  }

  surfaceDeliveryMark(deliveryId: string): boolean {
    const res = this.db
      .prepare('INSERT OR IGNORE INTO surface_deliveries (delivery_id, received_at) VALUES (?, ?)')
      .run(deliveryId, Date.now())
    return res.changes > 0
  }

  taskListLabelDefs(projectId?: number): TaskLabel[] {
    const rows = (
      projectId === undefined
        ? this.db.prepare('SELECT * FROM task_label_defs ORDER BY name ASC').all()
        : this.db.prepare('SELECT * FROM task_label_defs WHERE project_id = ? ORDER BY name ASC').all(projectId)
    ) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToLabel(r))
  }

  taskCreateLabelDef(input: CreateTaskLabelInput): TaskLabel {
    const now = Date.now()
    const color = input.color ?? '#888888'
    const res = this.db
      .prepare('INSERT INTO task_label_defs (project_id, name, color, created_at) VALUES (?, ?, ?, ?)')
      .run(input.projectId, input.name, color, now)
    return {
      id: res.lastInsertRowid as number,
      projectId: input.projectId,
      name: input.name,
      color,
      createdAt: now,
    }
  }

  taskGetLabels(taskId: number): TaskLabel[] {
    return this.taskLabelsForMany([taskId]).get(taskId) ?? []
  }

  taskListChildren(parentTaskId: number): Task[] {
    const rows = this.db
      .prepare(`SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.parent_task_id = ? ORDER BY t.number ASC`)
      .all(parentTaskId) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToTask(r))
  }

  // ---- OperonSpec runs ----

  specArtifactsRead(taskId: number): Record<string, string> {
    const rows = this.db.prepare('SELECT path, content FROM spec_artifacts WHERE task_id = ?').all(taskId) as {
      path: string
      content: string
    }[]
    return Object.fromEntries(rows.map((row) => [row.path, row.content]))
  }

  specArtifactsWrite(taskId: number, files: Record<string, string | null>): void {
    const upsert = this.db.prepare(`INSERT INTO spec_artifacts (task_id, path, content, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(task_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`)
    const remove = this.db.prepare('DELETE FROM spec_artifacts WHERE task_id = ? AND path = ?')
    this.db.transaction(() => {
      const now = Date.now()
      for (const [file, content] of Object.entries(files)) {
        if (content === null) remove.run(taskId, file)
        else upsert.run(taskId, file, content, now)
      }
    })()
  }

  specRunGet(taskId: number): SpecRun | null {
    const row = this.db.prepare('SELECT * FROM spec_runs WHERE task_id = ?').get(taskId) as
      Record<string, unknown> | undefined
    return row ? this.rowToSpecRun(row) : null
  }

  specRunCreate(input: CreateSpecRunInput): SpecRun {
    const now = Date.now()
    this.db
      .prepare('INSERT INTO spec_runs (task_id, stage, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(input.taskId, input.stage, JSON.stringify(input.config), now, now)
    return this.specRunGet(input.taskId)!
  }

  specRunUpdate(taskId: number, updates: UpdateSpecRunInput): SpecRun | null {
    const sets: string[] = ['updated_at = ?']
    const values: unknown[] = [Date.now()]
    if (updates.stage !== undefined) {
      sets.push('stage = ?')
      values.push(updates.stage)
    }
    if (updates.config !== undefined) {
      sets.push('config = ?')
      values.push(JSON.stringify(updates.config))
    }
    if (updates.designSha !== undefined) {
      sets.push('design_sha = ?')
      values.push(updates.designSha)
    }
    if (updates.workflowRunId !== undefined) {
      sets.push('workflow_run_id = ?')
      values.push(updates.workflowRunId)
      // A new run joins the spec's history rather than replacing it.
      if (updates.workflowRunId !== null) {
        sets.push(
          "run_ids = CASE WHEN EXISTS (SELECT 1 FROM json_each(run_ids) WHERE value = ?) THEN run_ids ELSE json_insert(run_ids, '$[#]', ?) END",
        )
        values.push(updates.workflowRunId, updates.workflowRunId)
      }
    }
    if (updates.build !== undefined) {
      sets.push('build = ?')
      values.push(JSON.stringify(updates.build))
    }
    if (updates.rulings !== undefined) {
      sets.push('rulings = ?')
      values.push(JSON.stringify(updates.rulings))
    }
    if (updates.error !== undefined) {
      sets.push('error = ?')
      values.push(updates.error)
    }
    if (updates.proposal !== undefined) {
      sets.push('proposal = ?')
      values.push(updates.proposal === null ? null : JSON.stringify(updates.proposal))
    }
    this.db.prepare(`UPDATE spec_runs SET ${sets.join(', ')} WHERE task_id = ?`).run(...values, taskId)
    return this.specRunGet(taskId)
  }

  specRunList(stages: readonly SpecStage[]): SpecRun[] {
    if (stages.length === 0) return []
    const rows = this.db
      .prepare(`SELECT * FROM spec_runs WHERE stage IN (${stages.map(() => '?').join(', ')})`)
      .all(...stages) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToSpecRun(r))
  }

  private rowToSpecRun(row: Record<string, unknown>): SpecRun {
    const stage = row.stage
    return {
      taskId: row.task_id as number,
      // An unknown stage can only come from a newer app version's write; treat it
      // as stopped so the run is visible and resumable rather than a crash.
      stage: isSpecStage(stage) ? stage : 'stopped',
      config: JSON.parse(row.config as string) as SpecRunConfig,
      designSha: (row.design_sha as string | null) ?? null,
      workflowRunId: (row.workflow_run_id as string | null) ?? null,
      runIds: JSON.parse((row.run_ids as string | undefined) ?? '[]') as string[],
      build: JSON.parse((row.build as string | undefined) ?? '[]') as SpecTicketBuild[],
      rulings: JSON.parse((row.rulings as string | undefined) ?? '[]') as SpecRuling[],
      error: (row.error as string | null) ?? null,
      proposal: row.proposal ? (JSON.parse(row.proposal as string) as SpecSwitchProposal) : null,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    }
  }

  private setTaskLabelsInternal(taskId: number, labelIds: number[]): void {
    this.db.prepare('DELETE FROM task_labels WHERE task_id = ?').run(taskId)
    const ins = this.db.prepare('INSERT OR IGNORE INTO task_labels (task_id, label_id) VALUES (?, ?)')
    for (const lid of labelIds) ins.run(taskId, lid)
  }

  private taskLabelsForMany(taskIds: number[]): Map<number, TaskLabel[]> {
    const map = new Map<number, TaskLabel[]>()
    if (taskIds.length === 0) return map
    const placeholders = taskIds.map(() => '?').join(', ')
    const rows = this.db
      .prepare(
        `SELECT tl.task_id AS link_task_id, d.* FROM task_labels tl
           JOIN task_label_defs d ON d.id = tl.label_id
          WHERE tl.task_id IN (${placeholders}) ORDER BY d.name ASC`,
      )
      .all(...taskIds) as Array<Record<string, unknown>>
    for (const row of rows) {
      const tid = row.link_task_id as number
      const list = map.get(tid) ?? []
      list.push(this.rowToLabel(row))
      map.set(tid, list)
    }
    return map
  }

  private appendActivityInternal(taskId: number, entry: TaskActivityInput, now: number): TaskActivity {
    const res = this.db
      .prepare(
        `INSERT INTO task_activity (task_id, kind, actor_type, actor_id, actor_name, body, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        taskId,
        entry.kind,
        entry.actorType,
        entry.actorId ?? null,
        entry.actorName,
        entry.body ?? '',
        entry.meta != null ? JSON.stringify(entry.meta) : null,
        now,
      )
    return {
      id: res.lastInsertRowid as number,
      taskId,
      kind: entry.kind,
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      actorName: entry.actorName,
      body: entry.body ?? '',
      meta: entry.meta ?? null,
      createdAt: now,
    }
  }

  // ---- Notification inbox ----------------------------------------------------

  notificationUpsert(input: NotifyInput): Notification {
    const now = Date.now()
    // Coalesce: one live (non-archived) row per sourceKey. A repeat event
    // updates the row and re-unreads it rather than stacking a duplicate.
    const existing = this.db
      .prepare('SELECT id FROM notifications WHERE source_key = ? AND archived_at IS NULL')
      .get(input.sourceKey) as { id: number } | undefined
    if (existing) {
      this.db
        .prepare(
          `UPDATE notifications SET
             kind = ?, severity = ?, project_id = ?, workspace_id = ?, chat_id = ?,
             task_id = ?, agent_id = ?, title = ?, body = ?, read_at = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.kind,
          input.severity,
          input.projectId ?? null,
          input.workspaceId ?? null,
          input.chatId ?? null,
          input.taskId ?? null,
          input.agentId ?? null,
          input.title,
          input.body ?? null,
          now,
          existing.id,
        )
      return this.notificationGet(existing.id)!
    }
    const res = this.db
      .prepare(
        `INSERT INTO notifications (
           kind, severity, project_id, workspace_id, chat_id, task_id, agent_id,
           title, body, source_key, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.kind,
        input.severity,
        input.projectId ?? null,
        input.workspaceId ?? null,
        input.chatId ?? null,
        input.taskId ?? null,
        input.agentId ?? null,
        input.title,
        input.body ?? null,
        input.sourceKey,
        now,
        now,
      )
    return this.notificationGet(res.lastInsertRowid as number)!
  }

  notificationGet(id: number): Notification | null {
    const row = this.db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as
      Record<string, unknown> | undefined
    return row ? this.rowToNotification(row) : null
  }

  notificationList(query: ListNotificationsQuery): Notification[] {
    const clauses = ['archived_at IS NULL', "kind NOT IN ('assistant_message', 'assistant_approval')"]
    const params: unknown[] = []
    if (query.severity) {
      clauses.push('severity = ?')
      params.push(query.severity)
    }
    if (query.unreadOnly) clauses.push('read_at IS NULL')
    if (query.cursor) {
      clauses.push('id < ?')
      params.push(query.cursor)
    }
    params.push(query.limit ?? 50)
    const rows = this.db
      .prepare(
        `SELECT * FROM notifications WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...params) as Record<string, unknown>[]
    return rows.map((r) => this.rowToNotification(r))
  }

  notificationMarkRead(ids: number[] | 'all'): number[] {
    const now = Date.now()
    if (ids === 'all') {
      const unread = this.db
        .prepare(
          "SELECT id FROM notifications WHERE read_at IS NULL AND archived_at IS NULL AND kind NOT IN ('assistant_message', 'assistant_approval')",
        )
        .all() as { id: number }[]
      this.db
        .prepare(
          "UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND archived_at IS NULL AND kind NOT IN ('assistant_message', 'assistant_approval')",
        )
        .run(now)
      return unread.map((r) => r.id)
    }
    const stmt = this.db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL')
    const changed: number[] = []
    for (const id of ids) {
      if (stmt.run(now, id).changes > 0) changed.push(id)
    }
    return changed
  }

  notificationSettleNeedsInput(sourceKey: string | null, { markRead }: { markRead: boolean }): number[] {
    // Read rows count too: viewing the chat reads its row long before the approval
    // is answered, and the row must still stop asking once it is.
    // A task's row is settled by its own source only: after a restart a task can
    // still be waiting on the human (its agent asked in a comment), a chat cannot.
    const kinds = sourceKey == null ? "kind = 'chat_needs_input'" : "kind IN ('chat_needs_input', 'task_needs_input')"
    const clauses = [
      kinds,
      'archived_at IS NULL',
      markRead ? "(severity = 'action' OR read_at IS NULL)" : "severity = 'action'",
    ]
    const params: unknown[] = []
    if (sourceKey != null) {
      clauses.push('source_key = ?')
      params.push(sourceKey)
    }
    const rows = this.db.prepare(`SELECT id FROM notifications WHERE ${clauses.join(' AND ')}`).all(...params) as {
      id: number
    }[]
    if (rows.length === 0) return []
    const stmt = this.db.prepare(
      markRead
        ? "UPDATE notifications SET severity = 'info', read_at = COALESCE(read_at, ?) WHERE id = ?"
        : "UPDATE notifications SET severity = 'info' WHERE id = ?",
    )
    const now = Date.now()
    for (const row of rows) {
      if (markRead) stmt.run(now, row.id)
      else stmt.run(row.id)
    }
    return rows.map((r) => r.id)
  }

  notificationMarkReadBySource(sourceKey: string, kind?: NotificationKind): number[] {
    const now = Date.now()
    const kindClause = kind ? ' AND kind = ?' : ''
    const params: unknown[] = kind ? [sourceKey, kind] : [sourceKey]
    const rows = this.db
      .prepare(
        `SELECT id FROM notifications
         WHERE source_key = ?${kindClause} AND read_at IS NULL AND archived_at IS NULL`,
      )
      .all(...params) as { id: number }[]
    if (rows.length === 0) return []
    const stmt = this.db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?')
    for (const row of rows) stmt.run(now, row.id)
    return rows.map((r) => r.id)
  }

  notificationMarkReadBySourcePrefix(prefix: string): number[] {
    if (!prefix) return []
    const now = Date.now()
    // substr rather than LIKE: no wildcard escaping to get wrong.
    const rows = this.db
      .prepare(
        `SELECT id FROM notifications
         WHERE substr(source_key, 1, length(?)) = ? AND read_at IS NULL AND archived_at IS NULL`,
      )
      .all(prefix, prefix) as { id: number }[]
    if (rows.length === 0) return []
    const stmt = this.db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?')
    for (const row of rows) stmt.run(now, row.id)
    return rows.map((r) => r.id)
  }

  notificationArchive(ids: number[] | 'all'): number[] {
    const now = Date.now()
    if (ids === 'all') {
      const live = this.db.prepare('SELECT id FROM notifications WHERE archived_at IS NULL').all() as { id: number }[]
      this.db.prepare('UPDATE notifications SET archived_at = ? WHERE archived_at IS NULL').run(now)
      return live.map((r) => r.id)
    }
    const stmt = this.db.prepare('UPDATE notifications SET archived_at = ? WHERE id = ? AND archived_at IS NULL')
    const changed: number[] = []
    for (const id of ids) {
      if (stmt.run(now, id).changes > 0) changed.push(id)
    }
    return changed
  }

  notificationPrune(before: number): number {
    // A live row is kept however old: unread still needs the user. Once read or
    // dismissed it is only history, and the source (chat / task) keeps the real one.
    return this.db
      .prepare(
        `DELETE FROM notifications
         WHERE (archived_at IS NOT NULL AND archived_at < ?)
            OR (read_at IS NOT NULL AND read_at < ?)`,
      )
      .run(before, before).changes
  }

  notificationUnreadCounts(): UnreadCounts {
    return this.db
      .prepare(
        `
      SELECT
        COUNT(CASE WHEN kind NOT IN ('assistant_message', 'assistant_approval') THEN 1 END) AS total,
        COUNT(CASE WHEN kind NOT IN ('assistant_message', 'assistant_approval') AND severity = 'action' THEN 1 END) AS action,
        COUNT(CASE WHEN kind IN ('assistant_message', 'assistant_approval') THEN 1 END) AS assistantTotal,
        COUNT(CASE WHEN kind IN ('assistant_message', 'assistant_approval') AND severity = 'action' THEN 1 END) AS assistantAction
      FROM notifications WHERE read_at IS NULL AND archived_at IS NULL
    `,
      )
      .get() as UnreadCounts
  }

  private rowToNotification(row: Record<string, unknown>): Notification {
    return {
      id: row.id as number,
      kind: row.kind as NotificationKind,
      severity: row.severity as NotificationSeverity,
      projectId: (row.project_id as number | null) ?? null,
      workspaceId: (row.workspace_id as number | null) ?? null,
      chatId: (row.chat_id as number | null) ?? null,
      taskId: (row.task_id as number | null) ?? null,
      agentId: (row.agent_id as number | null) ?? null,
      title: row.title as string,
      body: (row.body as string | null) ?? null,
      sourceKey: row.source_key as string,
      readAt: (row.read_at as number | null) ?? null,
      archivedAt: (row.archived_at as number | null) ?? null,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    }
  }

  private rowToTask(row: Record<string, unknown>): Task {
    const binding = row.execution_chat_id != null ? this.getScopedChat(row.execution_chat_id as number) : null
    const assignedAgent = row.assigned_agent_id != null ? this.getAgent(row.assigned_agent_id as number) : null
    // A coordinator can be idle while its tickets are working. Prefer its own
    // active session, then an active child; never use project-wide agent status.
    const activeChild =
      isSpecStage(row.spec_stage) && binding?.status !== 'active'
        ? (this.db
            .prepare(
              `SELECT b.id FROM tasks t JOIN chats b ON b.id = t.execution_chat_id
          WHERE t.parent_task_id = ? AND t.status NOT IN ('done', 'cancelled') AND b.scope_status = 'active' AND b.scope_closed_at IS NULL
          ORDER BY t.number LIMIT 1`,
            )
            .get(row.id) as { id: number } | undefined)
        : undefined
    const execution = activeChild ? this.getScopedChat(activeChild.id) : binding
    const executionAgent = execution ? this.getAgent(execution.agentId) : null
    const summary = (agent: typeof assignedAgent) =>
      agent ? { id: agent.id, name: agent.name, provider: agent.provider, model: agent.model } : null
    return {
      assignedAgent: summary(assignedAgent),
      executionStatus: execution?.status ?? null,
      executionAgent: summary(executionAgent),
      id: row.id as number,
      projectId: row.project_id as number,
      number: row.number as number,
      title: row.title as string,
      titleSource: row.title_source === 'auto' ? 'auto' : 'user',
      description: (row.description as string) ?? '',
      attachments: parseTaskAttachments(row.attachments),
      workspaceMode: row.workspace_mode === 'shared' ? 'shared' : 'new',
      pullRequest: parsePullRequest(row.pull_request),
      status: row.status as ProjectTaskStatus,
      priority: row.priority as TaskPriority,
      assignedAgentId: (row.assigned_agent_id as number | null) ?? null,
      parentTaskId: (row.parent_task_id as number | null) ?? null,
      sourceChannelId: (row.source_channel_id as number | null) ?? null,
      sourceChatId: (row.source_chat_id as number | null) ?? null,
      sourceMessageId: (row.source_message_id as number | null) ?? null,
      branchName: (row.branch_name as string | null) ?? null,
      workspaceId: (row.workspace_id as number | null) ?? null,
      executionChatId: (row.execution_chat_id as number | null) ?? null,
      specStage: isSpecStage(row.spec_stage) ? row.spec_stage : null,
      blockedBy: row.blocked_by ? (JSON.parse(row.blocked_by as string) as number[]) : null,
      specProgress: specProgressOf(row.spec_progress),
      ticketState: isTicketState(row.ticket_state) ? row.ticket_state : null,
      createdBy: row.created_by as Task['createdBy'],
      archivedAt: (row.archived_at as number | null) ?? null,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    }
  }

  private rowToLabel(row: Record<string, unknown>): TaskLabel {
    return {
      id: row.id as number,
      projectId: row.project_id as number,
      name: row.name as string,
      color: row.color as string,
      createdAt: row.created_at as number,
    }
  }

  private rowToActivity(row: Record<string, unknown>): TaskActivity {
    const metaRaw = row.meta as string | null
    return {
      id: row.id as number,
      taskId: row.task_id as number,
      kind: row.kind as TaskActivity['kind'],
      actorType: row.actor_type as TaskActivity['actorType'],
      actorId: (row.actor_id as number | null) ?? null,
      actorName: row.actor_name as string,
      body: (row.body as string) ?? '',
      meta: metaRaw ? (JSON.parse(metaRaw) as Record<string, unknown>) : null,
      createdAt: row.created_at as number,
    }
  }

  // ---- Channel: stream deliveries ----

  private routeStream(message: ChannelMessage, purpose: 'post' | 'thread-brief'): void {
    if (message.senderType === 'system' || (message.senderType === 'human' && isResetCommand(message.content))) return
    const channel = this.getChannel(message.channelId)
    if (!channel) throw new Error('Channel not found')
    const members = this.listMembers(channel.id).map((m) => m.agentId)
    // open_thread names its assignee explicitly. References in the brief
    // must not invite additional agents into the thread.
    const mentions =
      purpose === 'post' && message.content.includes('@')
        ? mentionedMembers(this, channel.id, message.content)
            .map((a) => a.id)
            .filter((id) => message.senderType !== 'agent' || id !== message.senderId)
        : []
    const root = message.threadRootId
    let ownerId: number | null = null
    let route = 'channel'
    let targets: ScopedChat[] = []
    if (root != null) {
      let thread = this.getThread(root)
      if (thread && thread.channelId !== channel.id) throw new Error('Invalid thread')
      if (thread && thread.ownerAgentId == null && message.senderType === 'human' && mentions.length) {
        thread = this.claimThread(root, mentions[0])
      }
      if (thread) {
        ownerId = thread.ownerAgentId
        const participants = new Set(this.listChatsInScope('thread', String(root)).map((c) => c.agentId))
        // Posting details under one's own answer does not start a thread
        // session. An explicit brief or an incoming reply does.
        const ownerPosting = message.senderType === 'agent' && message.senderId === thread.ownerAgentId
        if (thread.ownerAgentId != null && (purpose === 'thread-brief' || !ownerPosting)) {
          participants.add(thread.ownerAgentId)
        }
        for (const id of mentions) participants.add(id)
        for (const id of participants) {
          if (members.includes(id)) targets.push(ensureThreadChat(this, thread, id))
        }
      }
      route = targets.length || thread?.ownerAgentId != null ? 'thread' : 'ownerless'
    }
    if (route !== 'thread') {
      const current = new Map(this.listChatsInScope('app', String(channel.id)).map((chat) => [chat.agentId, chat]))
      targets = members.map((id) => current.get(id) ?? ensureChannelSession(this, channel, id))
    }
    const wake = wakeTargets(message, mentions, ownerId, purpose)
    const forwarded =
      route === 'thread' &&
      message.senderChatId != null &&
      this.getScopedChat(message.senderChatId)?.scopeKind === 'app'
    const put = this.db.prepare(`INSERT INTO agent_inbox
      (recipient_chat_id,event_key,policy,message_id,thread_root,routed_as,priority,defer_until_next_turn,created_at,updated_at)
      VALUES(?,?,'stream',?,?,?,?,?,?,?)`)
    for (const chat of targets) {
      if (
        message.senderChatId != null
          ? message.senderChatId === chat.id
          : message.senderType === 'agent' && message.senderId === chat.agentId
      )
        continue
      const deferUntilNextTurn = wake != null && !wake.has(chat.agentId)
      const important = message.senderType === 'human' || mentions.includes(chat.agentId) || forwarded
      put.run(
        chat.id,
        'stream/' + message.id,
        message.id,
        root,
        route,
        Number(important),
        Number(deferUntilNextTurn),
        message.createdAt,
        message.createdAt,
      )
    }
  }

  private pendingStream(agentId: number, kind: 'app' | 'thread', key: number): ChannelMessage[] {
    const chat = this.findScopedChat(kind, String(key), agentId)
    if (!chat) return []
    const rows = this.db
      .prepare(
        `SELECT m.*,i.priority,i.defer_until_next_turn FROM agent_inbox i
      JOIN channel_messages m ON m.id=i.message_id
      JOIN channel_members cm ON cm.channel_id=m.channel_id AND cm.agent_id=?
      LEFT JOIN channel_threads t ON t.root_message_id=i.thread_root
      WHERE i.recipient_chat_id=? AND i.policy='stream' AND i.state='pending'
        AND (i.routed_as!='ownerless' OR t.owner_agent_id IS NULL)
      ORDER BY m.id`,
      )
      .all(agentId, chat.id) as Record<string, unknown>[]
    return rows.map((row) => ({
      ...this.rowToChannelMessage(row),
      important: !!row.priority,
      deferUntilNextTurn: !!row.defer_until_next_turn,
    }))
  }

  getUnreadChannelMessages(agentId: number, channelId: number): ChannelMessage[] {
    return this.pendingStream(agentId, 'app', channelId)
  }

  getUnreadThreadMessages(agentId: number, rootMessageId: number): ChannelMessage[] {
    return this.pendingStream(agentId, 'thread', rootMessageId)
  }

  settleStream(chatId: number, ids: number[], reason = 'read'): void {
    if (!ids.length) return
    this.db
      .prepare(
        `UPDATE agent_inbox SET state='done',reason=?,updated_at=?
      WHERE recipient_chat_id=? AND policy='stream' AND state='pending'
      AND message_id IN (SELECT value FROM json_each(?))`,
      )
      .run(reason, Date.now(), chatId, JSON.stringify(ids))
  }

  hasWakeMessage(chatId: number, messageId: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM agent_inbox WHERE recipient_node='' AND recipient_chat_id=?
      AND event_key=? AND state='pending' AND policy='stream' AND defer_until_next_turn=0`,
      )
      .get(chatId, 'stream/' + messageId)
  }

  beginStream(chatId: number, ids: number[], claim: string): void {
    if (!ids.length) return
    this.db
      .transaction(() => {
        const now = Date.now()
        const result = this.db
          .prepare(
            `UPDATE agent_inbox SET state='claimed',claim_id=?,send_started_at=?,updated_at=?
        WHERE recipient_chat_id=? AND policy='stream' AND state='pending'
        AND message_id IN (SELECT value FROM json_each(?))
        AND EXISTS(SELECT 1 FROM chats c JOIN channel_members cm ON cm.agent_id=c.actor_agent_id
          JOIN channel_messages m ON m.channel_id=cm.channel_id WHERE c.id=? AND c.scope_closed_at IS NULL
          AND m.id=agent_inbox.message_id)
        AND (routed_as!='ownerless' OR NOT EXISTS(SELECT 1 FROM channel_threads t
          WHERE t.root_message_id=agent_inbox.thread_root AND t.owner_agent_id IS NOT NULL))`,
          )
          .run(claim, now, now, chatId, JSON.stringify(ids), chatId)
        if (result.changes !== ids.length) throw new Error('Channel delivery superseded')
      })
      .immediate()
  }

  finishStream(chatId: number, claim: string, omitted: number[], success: boolean): void {
    this.db
      .transaction(() => {
        const settled = new AgentInbox(this.db).settle('stream', chatId, claim, success ? 'done' : 'uncertain')
        if (settled && success) this.settleStream(chatId, omitted, 'omitted')
      })
      .immediate()
  }

  // ---- Channel: the person's unread (cursors on channels / root messages) ----
  // Each count walks the partial index idx_messages_agent_main / _reply from the
  // cursor on and stops at UNREAD_CAP, so it costs at most that many index steps
  // per channel or thread, however long the history.

  listChannelUnread(): ChannelUnread[] {
    const main = this.db
      .prepare(
        `SELECT c.id AS channel_id,
                (SELECT COUNT(*) FROM (SELECT 1 FROM channel_messages m
                  WHERE m.channel_id = c.id AND m.thread_root_id IS NULL AND m.sender_type = 'agent'
                    AND m.id > c.human_last_read_id LIMIT ?)) AS n
         FROM channels c WHERE c.archived_at IS NULL`,
      )
      .all(UNREAD_CAP) as Array<{ channel_id: number; n: number }>
    const byChannel = new Map<number, ChannelUnread>()
    for (const row of main) {
      if (row.n > 0) byChannel.set(row.channel_id, { channelId: row.channel_id, unread: row.n, threads: {} })
    }
    for (const row of this.threadUnreadRows(null)) {
      let entry = byChannel.get(row.channel_id)
      if (!entry) {
        entry = { channelId: row.channel_id, unread: 0, threads: {} }
        byChannel.set(row.channel_id, entry)
      }
      entry.threads[row.root_id] = row.n
    }
    return [...byChannel.values()]
  }

  getChannelUnread(channelId: number): ChannelUnread | null {
    const channel = this.db
      .prepare('SELECT human_last_read_id FROM channels WHERE id = ? AND archived_at IS NULL')
      .get(channelId) as { human_last_read_id: number } | undefined
    if (!channel) return null
    const { n } = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM (SELECT 1 FROM channel_messages
          WHERE channel_id = ? AND thread_root_id IS NULL AND sender_type = 'agent' AND id > ? LIMIT ?)`,
      )
      .get(channelId, channel.human_last_read_id, UNREAD_CAP) as { n: number }
    const threads: Record<number, number> = {}
    for (const row of this.threadUnreadRows(channelId)) threads[row.root_id] = row.n
    return { channelId, unread: n, threads }
  }

  /** Threads with unread agent replies, in one channel or (null) everywhere. */
  private threadUnreadRows(channelId: number | null): Array<{ channel_id: number; root_id: number; n: number }> {
    const rows = this.db
      .prepare(
        `SELECT r.channel_id, r.id AS root_id,
                (SELECT COUNT(*) FROM (SELECT 1 FROM channel_messages m
                  WHERE m.thread_root_id = r.id AND m.sender_type = 'agent'
                    AND m.id > r.human_thread_read_id LIMIT ?)) AS n
         FROM channel_messages r JOIN channels c ON c.id = r.channel_id AND c.archived_at IS NULL
         WHERE r.thread_root_id IS NULL AND r.reply_count > 0 AND (? IS NULL OR r.channel_id = ?)`,
      )
      .all(UNREAD_CAP, channelId, channelId) as Array<{ channel_id: number; root_id: number; n: number }>
    return rows.filter((row) => row.n > 0)
  }

  markChannelRead(channelId: number, upTo?: number): void {
    this.db
      .prepare(
        `UPDATE channels SET human_last_read_id = MAX(human_last_read_id,
           COALESCE(?, (SELECT MAX(id) FROM channel_messages WHERE channel_id = ?), 0))
         WHERE id = ?`,
      )
      .run(upTo ?? null, channelId, channelId)
  }

  markThreadRead(rootMessageId: number, upTo?: number): void {
    this.db
      .prepare(
        `UPDATE channel_messages SET human_thread_read_id = MAX(human_thread_read_id,
           COALESCE(?, (SELECT MAX(id) FROM channel_messages WHERE thread_root_id = ?), 0))
         WHERE id = ? AND thread_root_id IS NULL`,
      )
      .run(upTo ?? null, rootMessageId, rootMessageId)
  }

  // ---- IM: Providers ----

  createIMProvider(input: CreateIMProviderInput): IMProviderRecord {
    const now = Date.now()
    const stmt = this.db.prepare(
      `INSERT INTO im_providers (
         source, instance_id, agent_id, self_user_id, self_bot_id,
         display_name, credentials_json, config_json, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const res = stmt.run(
      input.source,
      input.instanceId,
      input.agentId,
      input.selfUserId,
      input.selfBotId ?? null,
      input.displayName,
      input.credentialsJson,
      input.configJson ?? null,
      input.enabled === false ? 0 : 1,
      now,
      now,
    )
    const id = Number(res.lastInsertRowid)
    const record = this.getIMProvider(id)
    if (!record) throw new Error(`createIMProvider: row ${id} not found after insert`)
    return record
  }

  getIMProvider(id: number): IMProviderRecord | null {
    const row = this.db.prepare('SELECT * FROM im_providers WHERE id = ?').get(id) as
      Record<string, unknown> | undefined
    return row ? this.rowToIMProvider(row) : null
  }

  getIMProviderByInstance(source: IMSource, instanceId: string): IMProviderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM im_providers WHERE source = ? AND instance_id = ?')
      .get(source, instanceId) as Record<string, unknown> | undefined
    return row ? this.rowToIMProvider(row) : null
  }

  listIMProviders(filter: { source?: IMSource; enabled?: boolean } = {}): IMProviderRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter.source) {
      clauses.push('source = ?')
      params.push(filter.source)
    }
    if (filter.enabled !== undefined) {
      clauses.push('enabled = ?')
      params.push(filter.enabled ? 1 : 0)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db.prepare(`SELECT * FROM im_providers ${where} ORDER BY id ASC`).all(...params) as Array<
      Record<string, unknown>
    >
    return rows.map((r) => this.rowToIMProvider(r))
  }

  updateIMProvider(id: number, updates: UpdateIMProviderInput): void {
    const sets: string[] = []
    const params: unknown[] = []
    const push = (col: string, val: unknown) => {
      sets.push(`${col} = ?`)
      params.push(val)
    }
    if (updates.instanceId !== undefined) push('instance_id', updates.instanceId)
    if (updates.agentId !== undefined) push('agent_id', updates.agentId)
    if (updates.selfUserId !== undefined) push('self_user_id', updates.selfUserId)
    if (updates.selfBotId !== undefined) push('self_bot_id', updates.selfBotId)
    if (updates.displayName !== undefined) push('display_name', updates.displayName)
    if (updates.credentialsJson !== undefined) push('credentials_json', updates.credentialsJson)
    if (updates.configJson !== undefined) push('config_json', updates.configJson)
    if (updates.enabled !== undefined) push('enabled', updates.enabled ? 1 : 0)
    if (sets.length === 0) return
    push('updated_at', Date.now())
    params.push(id)
    this.db.prepare(`UPDATE im_providers SET ${sets.join(', ')} WHERE id = ?`).run(...params)
  }

  deleteIMProvider(id: number): void {
    this.db.prepare('DELETE FROM im_providers WHERE id = ?').run(id)
  }

  // ---- Legacy IM history (read only) ----

  listIMMessages(
    source: IMSource,
    sourceChannel: string,
    opts: {
      afterId?: number
      beforeId?: number
      limit?: number
      recipientAgentId?: number
      providerInstanceId?: number
    } = {},
  ): IMMessageRow[] {
    const clauses = ['source = ?', 'source_channel = ?']
    const params: unknown[] = [source, sourceChannel]
    if (opts.recipientAgentId !== undefined) {
      clauses.push('recipient_agent_id = ?')
      params.push(opts.recipientAgentId)
    }
    if (opts.providerInstanceId !== undefined) {
      clauses.push('provider_instance_id=?')
      params.push(opts.providerInstanceId)
    }
    if (opts.afterId !== undefined) {
      clauses.push('id > ?')
      params.push(opts.afterId)
    }
    if (opts.beforeId !== undefined) {
      clauses.push('id < ?')
      params.push(opts.beforeId)
    }
    const limit = Math.max(1, Math.min(opts.limit ?? 500, 2000))
    params.push(limit)
    const rows = this.db
      .prepare(`SELECT * FROM im_messages WHERE ${clauses.join(' AND ')} ORDER BY id ASC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToIMMessage(r))
  }

  // ---- IM: interactive chat routing ----

  upsertIMInteractiveChat(input: UpsertIMInteractiveChatInput): IMInteractiveChat {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO im_chat_selections (source, external_id, chat_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source, external_id) DO UPDATE SET
           chat_id    = excluded.chat_id,
           updated_at = excluded.updated_at`,
      )
      .run(input.source, input.externalId, input.chatId, now, now)
    const row = this.getIMInteractiveChat(input.source, input.externalId)
    if (!row) throw new Error(`upsertIMInteractiveChat: row missing after upsert`)
    return row
  }

  getIMInteractiveChat(source: IMSource, externalId: string): IMInteractiveChat | null {
    const row = this.db
      .prepare('SELECT * FROM im_chat_selections WHERE source = ? AND external_id = ?')
      .get(source, externalId) as Record<string, unknown> | undefined
    return row ? this.rowToIMInteractiveChat(row) : null
  }

  getIMInteractiveChatByChatId(chatId: number): IMInteractiveChat | null {
    const row = this.db.prepare('SELECT * FROM im_chat_selections WHERE chat_id = ?').get(chatId) as
      Record<string, unknown> | undefined
    return row ? this.rowToIMInteractiveChat(row) : null
  }

  deleteIMInteractiveChat(source: IMSource, externalId: string): void {
    this.db.prepare('DELETE FROM im_chat_selections WHERE source = ? AND external_id = ?').run(source, externalId)
  }

  listIMInteractiveChatsBySource(source: IMSource): IMInteractiveChat[] {
    const rows = this.db
      .prepare('SELECT * FROM im_chat_selections WHERE source = ? ORDER BY chat_id ASC')
      .all(source) as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToIMInteractiveChat(r))
  }

  private rowToIMInteractiveChat(row: Record<string, unknown>): IMInteractiveChat {
    return {
      source: row.source as IMSource,
      externalId: row.external_id as string,
      chatId: row.chat_id as number,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    }
  }

  // ---- IM: row mappers ----

  private rowToIMProvider(row: Record<string, unknown>): IMProviderRecord {
    return {
      id: row.id as number,
      source: row.source as IMSource,
      instanceId: row.instance_id as string,

      agentId: row.agent_id as number,
      selfUserId: row.self_user_id as string,
      selfBotId: (row.self_bot_id as string | null) ?? null,
      displayName: row.display_name as string,
      credentialsJson: row.credentials_json as string,
      configJson: (row.config_json as string | null) ?? null,
      enabled: (row.enabled as number) === 1,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    }
  }

  // ---- ScopedChatStorageAdapter ----

  ensureScopedChat(input: UpsertScopedChatInput): ScopedChat {
    return this.db
      .transaction(() => {
        const existing = this.findScopedChat(
          input.scopeKind,
          input.scopeKey,
          input.agentId,
          input.imProviderInstanceId ?? null,
        )
        if (existing) {
          this.updateScopedChat(existing.id, input)
          return this.getScopedChat(existing.id)!
        }
        const { agentId, scopeKind, scopeKey, workspaceId, status, firstStartedAt, ...details } = input
        const now = Date.now()
        const data = JSON.stringify({ ...details, createdAt: now })
        const values = [agentId, scopeKind, scopeKey, workspaceId ?? null, status ?? 'offline', data]
        const id = Number(
          this.db
            .prepare(
              `INSERT INTO chats(actor_agent_id,scope_kind,scope_key,
        workspace_id,scope_status,scope_data,title,first_started_at) VALUES(?,?,?,?,?,?,?,?)`,
            )
            .run(...values, input.scopeDisplayName ?? 'Chat', firstStartedAt ?? null).lastInsertRowid,
        )
        return this.getScopedChat(id)!
      })
      .immediate()
  }

  updateScopedChat(id: number, updates: UpdateScopedChatInput): void {
    const current = this.getScopedChat(id)
    if (!current) return
    const prevStatus = current.status
    const { workspaceId, status, firstStartedAt } = updates
    if (updates.imProviderInstanceId !== undefined && updates.imProviderInstanceId !== current.imProviderInstanceId)
      throw new Error('Chat installation is immutable')
    const details = {
      scopeDisplayName: updates.scopeDisplayName,
      projectId: updates.projectId,
      metadata: updates.metadata,
      agentSessionId: updates.agentSessionId,
    }
    this.db
      .prepare(
        `UPDATE chats SET scope_data=json_patch(scope_data,?),
      scope_status=?,workspace_id=?,first_started_at=coalesce(first_started_at,?)
      WHERE id=? AND scope_closed_at IS NULL`,
      )
      .run(
        JSON.stringify(details),
        status ?? current.status,
        workspaceId === undefined ? current.workspaceId : workspaceId,
        firstStartedAt ?? null,
        id,
      )
    // Push persisted session transitions to the board, including the owning Spec.
    if ('status' in updates) {
      const binding = this.getScopedChat(id)
      // A channel session started or finished a turn: tell the channel's viewers
      // who is working, so a message the agents are on doesn't look ignored.
      if (binding?.scopeKind === 'app' && binding.status !== prevStatus) {
        emitChannelEvent(Number(binding.scopeKey), {
          type: 'sessions_working',
          agentIds: workingAgentIds(this.listChatsInScope('app', binding.scopeKey)),
        })
      }
      if (binding?.scopeKind === 'task') {
        const task = this.taskGet(Number(binding.scopeKey))
        if (task?.executionChatId === id) {
          // A task waiting on the human goes back to work when its session does —
          // they replied (a comment, or straight in its chat) and a new turn began.
          // An approval pending inside a running turn never passes here: that
          // session stays active the whole time (see task-needs-input.ts).
          if (task.status === 'needs_input' && updates.status === 'active' && prevStatus !== 'active') {
            this.taskUpdate(task.id, { status: 'in_progress' }, { type: 'system', name: 'system' })
          }
          broadcastTask(this, task.id)
          if (task.parentTaskId != null) broadcastTask(this, task.parentTaskId)
        }
      }
    }
  }

  closeScopedChat(id: number): void {
    this.rotateChat(id, false)
  }

  rotateChat(id: number, replace: boolean, waitingForStop?: number[]): number | null {
    return this.db
      .transaction(() => {
        const old = this.getScopedChat(id)
        if (!old) return null
        const now = Date.now()
        this.db.prepare("UPDATE chats SET scope_closed_at=?,scope_status='offline' WHERE id=?").run(now, id)
        const next = replace
          ? this.ensureScopedChat({
              agentId: old.agentId,
              scopeKey: old.scopeKey,
              scopeKind: old.scopeKind,
              scopeDisplayName: old.scopeDisplayName,
              channelKind: old.channelKind,
              workspaceId: old.workspaceId,
              projectId: old.projectId,
              agentSessionId: old.agentSessionId,
              imProviderInstanceId: old.imProviderInstanceId,
              metadata: {
                ...(old.scopeKind === 'app' || old.scopeKind === 'thread' ? {} : old.metadata),
                ...(waitingForStop && { waitingForStop }),
              },
            }).id
          : null
        if (next) {
          this.db
            .prepare(
              `UPDATE agent_inbox SET recipient_chat_id=?,claim_id=NULL,state='pending',updated_at=?
          WHERE recipient_chat_id=? AND policy='stream'
          AND (state='pending' OR (state='claimed' AND send_started_at IS NULL))`,
            )
            .run(next, now, id)
        }
        this.db
          .prepare(
            `UPDATE agent_inbox SET state='cancelled',reason='recipient_closed',payload=NULL,updated_at=?
        WHERE recipient_chat_id=? AND (state='pending' OR (state='claimed' AND send_started_at IS NULL))`,
          )
          .run(now, id)
        this.db.prepare('UPDATE tasks SET execution_chat_id=? WHERE execution_chat_id=?').run(next, id)
        return next
      })
      .immediate()
  }

  getScopedChat(id: number): ScopedChat | null {
    const chat = this.getChatScope(id)
    return chat?.closedAt == null ? chat : null
  }

  findScopedChat(
    scopeKind: ChatScopeKind,
    scopeKey: string,
    agentId: number,
    instance?: number | null,
  ): ScopedChat | null {
    const rows = this.db
      .prepare(
        `SELECT * FROM chats WHERE scope_closed_at IS NULL
      AND scope_kind=? AND scope_key=? AND actor_agent_id=?
      AND (? OR json_extract(scope_data,'$.imProviderInstanceId') IS ?)`,
      )
      .all(scopeKind, scopeKey, agentId, Number(instance === undefined), instance ?? null) as Record<string, unknown>[]
    return rows.length === 1 ? this.rowToScopedChat(rows[0]) : null
  }

  getChatScope(id: number): ScopedChat | null {
    const row = this.db.prepare('SELECT * FROM chats WHERE id=? AND scope_kind IS NOT NULL').get(id) as
      Record<string, unknown> | undefined
    return row ? this.rowToScopedChat(row) : null
  }

  listScopedChats(query: ListScopedChatsQuery): ScopedChat[] {
    const clauses = ['scope_closed_at IS NULL', 'scope_kind IS NOT NULL']
    const params: unknown[] = []
    for (const [field, value] of [
      ['actor_agent_id', query.agentId],
      ['scope_kind', query.scopeKind],
      ['scope_status', query.status],
      ["json_extract(scope_data,'$.projectId')", query.projectId],
      ["json_extract(scope_data,'$.imProviderInstanceId')", query.imProviderInstanceId],
    ] as const) {
      if (value === undefined) continue
      clauses.push(field + ' IS ?')
      params.push(value)
    }
    const rows = this.db
      .prepare(`SELECT * FROM chats WHERE ${clauses.join(' AND ')} ORDER BY id`)
      .all(...params) as Record<string, unknown>[]
    return rows.map((row) => this.rowToScopedChat(row))
  }

  listChatsInScope(scopeKind: ChatScopeKind, scopeKey: string): ScopedChat[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chats WHERE scope_kind=? AND scope_key=?
      AND scope_closed_at IS NULL ORDER BY id`,
      )
      .all(scopeKind, scopeKey) as Record<string, unknown>[]
    return rows.map((row) => this.rowToScopedChat(row))
  }

  // ---- Row mappers ----

  private rowToScopedChat(row: Record<string, unknown>): ScopedChat {
    const data = JSON.parse(String(row.scope_data)) as Partial<ScopedChat>
    return {
      id: Number(row.id),
      agentId: Number(row.actor_agent_id),
      scopeKind: row.scope_kind as ChatScopeKind,
      scopeKey: String(row.scope_key),
      scopeDisplayName: data.scopeDisplayName ?? null,
      channelKind: data.channelKind ?? 'channel',
      projectId: data.projectId ?? null,
      workspaceId: row.workspace_id as number | null,
      closedAt: row.scope_closed_at as number | null,
      firstStartedAt: row.first_started_at as number | null,
      status: row.scope_status as ScopedChatStatus,
      imProviderInstanceId: data.imProviderInstanceId ?? null,
      agentSessionId: data.agentSessionId ?? null,
      metadata: data.metadata ?? null,
      createdAt: data.createdAt ?? Number(row.updated_at),
      updatedAt: Number(row.updated_at),
    }
  }

  private rowToIMMessage(row: Record<string, unknown>): IMMessageRow {
    return {
      id: row.id as number,
      providerInstanceId: Number(row.provider_instance_id),
      recipientAgentId: (row.recipient_agent_id as number | null) ?? null,
      source: row.source as IMSource,
      sourceChannel: row.source_channel as string,
      sourceTs: row.source_ts as string,
      senderKind: row.sender_kind as IMSenderKind,
      senderId: row.sender_id as string,
      senderName: row.sender_name as string,
      senderAgentId: (row.sender_agent_id as number | null) ?? null,
      text: row.text as string,
      threadRef: (row.thread_ref as string | null) ?? null,
      replyToRef: (row.reply_to_ref as string | null) ?? null,
      attachmentsJson: (row.attachments_json as string | null) ?? null,
      rawJson: (row.raw_json as string | null) ?? null,
      receivedAt: row.received_at as number,
    }
  }

  // ---- Mobile Pairing ----

  insertMobilePairing(input: CreateMobilePairingInput): MobilePairingRow {
    const now = Date.now()
    const confirmedAt = input.status === 'confirmed' ? now : null
    const result = this.db
      .prepare(
        `INSERT INTO chat_mobile_pairings
         (desktop_id, mobile_device_id, mobile_public_key, mobile_fingerprint, mobile_label,
          pairing_nonce, status, created_at, confirmed_at, revoked_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT(desktop_id, mobile_device_id) DO UPDATE SET
           mobile_public_key = excluded.mobile_public_key,
           mobile_fingerprint = excluded.mobile_fingerprint,
           mobile_label = excluded.mobile_label,
           pairing_nonce = excluded.pairing_nonce,
           status = excluded.status,
           confirmed_at = excluded.confirmed_at,
           revoked_at = NULL,
           last_seen_at = NULL`,
      )
      .run(
        input.desktopId,
        input.mobileDeviceId,
        Buffer.from(input.mobilePublicKey),
        input.mobileFingerprint,
        input.mobileLabel ?? null,
        input.pairingNonce,
        input.status,
        now,
        confirmedAt,
      )
    void result
    const row = this.db
      .prepare('SELECT * FROM chat_mobile_pairings WHERE desktop_id = ? AND mobile_device_id = ?')
      .get(input.desktopId, input.mobileDeviceId) as Record<string, unknown>
    return rowToMobilePairing(row)
  }

  getMobilePairingByNonce(pairingNonce: string): MobilePairingRow | null {
    const row = this.db
      .prepare('SELECT * FROM chat_mobile_pairings WHERE pairing_nonce = ? ORDER BY created_at DESC LIMIT 1')
      .get(pairingNonce) as Record<string, unknown> | undefined
    return row ? rowToMobilePairing(row) : null
  }

  getMobilePairingByDevice(desktopId: string, mobileDeviceId: string): MobilePairingRow | null {
    const row = this.db
      .prepare('SELECT * FROM chat_mobile_pairings WHERE desktop_id = ? AND mobile_device_id = ?')
      .get(desktopId, mobileDeviceId) as Record<string, unknown> | undefined
    return row ? rowToMobilePairing(row) : null
  }

  listMobilePairings(desktopId: string): MobilePairingRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chat_mobile_pairings
         WHERE desktop_id = ? AND status != 'revoked'
         ORDER BY created_at DESC`,
      )
      .all(desktopId) as Array<Record<string, unknown>>
    return rows.map(rowToMobilePairing)
  }

  confirmMobilePairing(pairingNonce: string, confirmedAt: number): MobilePairingRow | null {
    const current = this.getMobilePairingByNonce(pairingNonce)
    if (!current) return null
    if (current.status === 'revoked') return null
    this.db
      .prepare(
        `UPDATE chat_mobile_pairings
         SET status = 'confirmed', confirmed_at = ?
         WHERE id = ?`,
      )
      .run(confirmedAt, current.id)
    return this.getMobilePairingByDevice(current.desktopId, current.mobileDeviceId)
  }

  setMobilePairingStatus(id: number, status: MobilePairingStatus, ts: number): void {
    if (status === 'revoked') {
      this.db.prepare('UPDATE chat_mobile_pairings SET status = ?, revoked_at = ? WHERE id = ?').run(status, ts, id)
      return
    }
    if (status === 'confirmed') {
      this.db.prepare('UPDATE chat_mobile_pairings SET status = ?, confirmed_at = ? WHERE id = ?').run(status, ts, id)
      return
    }
    this.db.prepare('UPDATE chat_mobile_pairings SET status = ? WHERE id = ?').run(status, id)
  }

  touchMobilePairingLastSeen(desktopId: string, mobileDeviceId: string, ts: number): void {
    this.db
      .prepare(
        `UPDATE chat_mobile_pairings
         SET last_seen_at = ?
         WHERE desktop_id = ? AND mobile_device_id = ?`,
      )
      .run(ts, desktopId, mobileDeviceId)
  }

  // ---- Machine peers ----

  getMachinePeer(nodeId: string): MachinePeerRow | null {
    const row = this.db.prepare('SELECT * FROM machine_peers WHERE node_id = ?').get(nodeId) as
      Record<string, unknown> | undefined
    return row ? rowToMachinePeer(row) : null
  }

  listMachinePeers(): MachinePeerRow[] {
    const rows = this.db.prepare('SELECT * FROM machine_peers ORDER BY changed_at DESC').all() as Array<
      Record<string, unknown>
    >
    return rows.map(rowToMachinePeer)
  }

  upsertMachinePeer(input: MachinePeerWrite): MachinePeerRow {
    this.db
      .prepare(
        `INSERT INTO machine_peers
         (node_id, public_key, fingerprint, label, status, source, introduced_by, changed_at, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(node_id) DO UPDATE SET
           public_key = excluded.public_key,
           fingerprint = excluded.fingerprint,
           label = excluded.label,
           status = excluded.status,
           source = excluded.source,
           introduced_by = excluded.introduced_by,
           changed_at = excluded.changed_at`,
      )
      .run(
        input.nodeId,
        Buffer.from(input.publicKey),
        input.fingerprint,
        input.label,
        input.status,
        input.source,
        input.introducedBy,
        input.changedAt,
        Date.now(),
      )
    return this.getMachinePeer(input.nodeId)!
  }

  touchMachinePeer(nodeId: string, ts: number): void {
    this.db.prepare('UPDATE machine_peers SET last_seen_at = ? WHERE node_id = ?').run(ts, nodeId)
  }

  close(): void {
    this.coordinators.close()
    if (this.searchBatchTimer) clearImmediate(this.searchBatchTimer)
    this.db.close()
  }
}

function rowToMachinePeer(row: Record<string, unknown>): MachinePeerRow {
  const blob = row.public_key as Buffer | Uint8Array
  return {
    id: row.id as number,
    nodeId: row.node_id as string,
    publicKey: new Uint8Array(blob),
    fingerprint: row.fingerprint as string,
    label: (row.label as string | null) ?? null,
    status: row.status as MachinePeerRow['status'],
    source: row.source as MachinePeerRow['source'],
    introducedBy: (row.introduced_by as string | null) ?? null,
    changedAt: row.changed_at as number,
    createdAt: row.created_at as number,
    lastSeenAt: (row.last_seen_at as number | null) ?? null,
  }
}

/** Escape LIKE special characters */
function escapeLike(s: string): string {
  return s.replace(/[%_\\]/g, (ch) => '\\' + ch)
}

function rowToProject(row: Record<string, unknown>): Project {
  return {
    id: row.id as number,
    name: row.name as string,
    rootPath: row.root_path as string,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    pinnedAt: (row.pinned_at as number | null) ?? null,
  }
}

function rowToWorkspace(row: Record<string, unknown>): Workspace {
  return {
    id: row.id as number,
    projectId: row.project_id as number,
    name: row.name as string,
    branchName: row.branch_name as string,
    worktreePath: row.worktree_path as string,
    originChatId: (row.origin_chat_id as number | null) ?? null,
    nameSource: (row.name_source as WorkspaceNameSource | undefined) ?? 'user',
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  }
}

const AGENT_SELECT = `SELECT a.*, json_extract(k.value, '$.workerModel') AS worker_model,
  json_extract(k.value, '$.backgroundModel') AS background_model
  FROM agents a LEFT JOIN kv k ON k.key = 'bot:models:' || a.id`

function rowToAgent(row: Record<string, unknown>): Agent {
  return {
    ...(isBotAvatarId(row.avatar_id) ? { avatarId: row.avatar_id } : {}),
    id: row.id as number,
    name: row.name as string,
    provider: row.provider as string,
    model: row.model as string,
    instructions: row.instructions as string,
    permissionMode: (row.permission_mode as string | null) ?? '',
    thinkingLevel: (row.thinking_level as string | null) ?? '',
    ...(row.worker_model ? { workerModel: String(row.worker_model) } : {}),
    ...(row.background_model ? { backgroundModel: String(row.background_model) } : {}),
    canDelegate: ((row.can_delegate as number | null) ?? 0) === 1,
    hidden: ((row.hidden as number | null) ?? 0) === 1,
    env: parseAgentEnv(row.env),
    createdAt: row.created_at as number,
  }
}

function parseAgentEnv(raw: unknown): Agent['env'] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: Agent['env'] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      const key = typeof r.key === 'string' ? r.key : ''
      const value = typeof r.value === 'string' ? r.value : ''
      const enabled = r.enabled === true
      if (!key) continue
      out.push({ key, value, enabled })
    }
    return out
  } catch {
    return []
  }
}

function rowToMobilePairing(row: Record<string, unknown>): MobilePairingRow {
  const blob = row.mobile_public_key as Buffer | Uint8Array
  const publicKey = blob instanceof Uint8Array ? new Uint8Array(blob) : Uint8Array.from(blob as Buffer)
  return {
    id: row.id as number,
    desktopId: row.desktop_id as string,
    mobileDeviceId: row.mobile_device_id as string,
    mobilePublicKey: publicKey,
    mobileFingerprint: row.mobile_fingerprint as string,
    mobileLabel: (row.mobile_label as string | null) ?? null,
    pairingNonce: row.pairing_nonce as string,
    status: row.status as MobilePairingStatus,
    createdAt: row.created_at as number,
    confirmedAt: (row.confirmed_at as number | null) ?? null,
    revokedAt: (row.revoked_at as number | null) ?? null,
    lastSeenAt: (row.last_seen_at as number | null) ?? null,
  }
}

function toCronjobScheduleSql(schedule: CronjobSchedule): CronjobScheduleSqlValue {
  return {
    type: 'daily',
    time: schedule.time,
    days: JSON.stringify(schedule.days),
    intervalMinutes:
      schedule.intervalMinutes != null && Number.isFinite(schedule.intervalMinutes)
        ? Math.max(1, Math.floor(schedule.intervalMinutes))
        : null,
    endTime: schedule.intervalMinutes != null ? (schedule.endTime ?? '23:59') : null,
  }
}

function rowToCronjobTask(row: CronjobRow): CronjobTask {
  const schedule = toCronjobSchedule(row)
  const status = toCronjobResultStatus(row.last_result_status)
  const hasLastResult = status !== null && row.last_result_finished_at !== null && row.last_result_duration_ms !== null

  let lastResult: CronjobRunResult | undefined
  if (hasLastResult) {
    lastResult = {
      status,
      output: row.last_result_output ?? undefined,
      error: row.last_result_error ?? undefined,
      finishedAt: row.last_result_finished_at!,
      durationMs: row.last_result_duration_ms!,
    }
  }

  const taskType: CronjobTask['taskType'] =
    row.task_type === 'canvas-workflow' || row.task_type === 'assistant' || row.task_type === 'bot-heartbeat'
      ? row.task_type
      : 'chat'

  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    taskType,
    coordinatorChatId: row.coordinator_chat_id ?? undefined,
    canvasWorkflowId: row.canvas_workflow_id ?? undefined,
    workspaceId: row.workspace_id ?? undefined,
    providerId: row.provider_id,
    modelId: row.model_id ?? undefined,
    modeId: row.mode_id ?? undefined,
    thinkingLevel: row.thinking_level ?? undefined,
    prompt: row.prompt,
    schedule,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRunAt: row.last_run_at ?? undefined,
    nextRunAt: row.next_run_at ?? undefined,
    lastResult,
  }
}

function toCronjobSchedule(row: CronjobRow): CronjobSchedule {
  const schedule: CronjobSchedule = {
    type: 'daily',
    time: row.schedule_time ?? '09:00',
    days: parseCronjobDays(row.schedule_days),
  }
  if (Number.isFinite(row.schedule_minutes) && row.schedule_minutes !== null) {
    schedule.intervalMinutes = Math.max(1, Math.floor(row.schedule_minutes))
    schedule.endTime = row.schedule_end_time ?? '23:59'
  }
  return schedule
}

function parseCronjobDays(daysRaw: string | null): number[] {
  if (!daysRaw) return []
  try {
    const value = JSON.parse(daysRaw) as unknown
    if (!Array.isArray(value)) return []
    const days = value
      .filter((day): day is number => typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6)
      .sort((a, b) => a - b)
    return Array.from(new Set(days))
  } catch {
    return []
  }
}

function toCronjobResultStatus(value: string | null): CronjobRunResult['status'] | null {
  if (value === 'success' || value === 'error') return value
  return null
}

function toCronjobHistoryStatus(value: string): CronjobExecutionHistoryItem['status'] {
  if (value === 'success' || value === 'error' || value === 'unknown') return value
  return 'unknown'
}

function rowToCanvasWorkflow(row: Record<string, unknown>): CanvasWorkflow {
  return {
    id: row.id as number,
    name: row.name as string,
    description: (row.description as string) || undefined,
    workspaceId: (row.workspace_id as number) || undefined,
    nodes: JSON.parse(row.nodes as string),
    edges: JSON.parse(row.edges as string),
    settings: row.settings ? JSON.parse(row.settings as string) : undefined,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  }
}

function parseChannelAttachments(value: unknown): ChannelAttachment[] {
  if (typeof value !== 'string' || value.length === 0) return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item): ChannelAttachment[] => {
      if (!item || typeof item !== 'object') return []
      const { url, mediaType, filename } = item as Record<string, unknown>
      if (typeof url !== 'string' || typeof mediaType !== 'string') return []
      return [{ url, mediaType, ...(typeof filename === 'string' && filename ? { filename } : {}) }]
    })
  } catch {
    return []
  }
}
