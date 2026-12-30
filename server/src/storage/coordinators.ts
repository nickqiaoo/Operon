import { CoordinatorWakes } from './coordinator-wakes.js'
import type Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import type {
  CoordinatorOwner,
  CreateLogicalProject,
  CreateProjectTask,
  DispatchInput,
  DispatchReceipt,
  LogicalProject,
  ProjectFromChat,
  ProjectLink,
  ResourceRef,
  UpdateLogicalProject,
  WorkActionInput,
  WorkActionReceipt,
  CoordinatorChange,
} from '@shared/coordinators'
import type { SqliteStorage } from './sqlite.js'

export class CoordinatorError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 503 = 409,
    message = code.replaceAll('_', ' '),
  ) {
    super(message)
  }
}

type ProjectRow = Omit<LogicalProject, 'coordinatorRef' | 'links' | 'archived' | 'workspaceId'> & {
  pullPolicyJson: string | null
  chatId: number
  archivedAt: number | null
  workspaceId: number | null
}
const projectQuery = `SELECT p.id logicalProjectId, p.name, p.description, p.instructions, p.version, p.pull_policy pullPolicyJson,
  p.created_at createdAt, p.updated_at updatedAt, p.archived_at archivedAt, c.chat_id chatId, h.workspace_id workspaceId
  FROM logical_projects p JOIN coordinators c ON c.owner_kind='project' AND c.owner_key=p.id
  JOIN chats h ON h.id=c.chat_id`

function digest(input: object) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

export interface PreparedDispatch {
  input: DispatchInput
  description: string
  config: { providerId: string; model: string; effort?: string }
}

export type TriggerRunState = { state: string; enabled: boolean; current: boolean }
export type PullWatchRow = { url: string; policy: string | null; notice: string | null }

export class CoordinatorStore {
  readonly wakes: CoordinatorWakes

  constructor(
    readonly db: Database.Database,
    readonly storage: SqliteStorage,
  ) {
    this.wakes = new CoordinatorWakes(db)
  }

  private readonly listeners = new Set<(change: CoordinatorChange) => void>()
  private readonly closers = new Set<() => void>()

  /**
   * Run `close` when this store's database closes. The coordinator runtime
   * (services/coordinator/lifecycle.ts) owns the inbox and background loops;
   * the store only tells it when to let go, so storage never imports services.
   */
  onClose(close: () => void): () => void {
    this.closers.add(close)
    return () => {
      this.closers.delete(close)
    }
  }

  close() {
    for (const close of [...this.closers]) {
      try {
        close()
      } catch (error) {
        console.warn('[coordinators] close failed', error)
      }
    }
    this.closers.clear()
  }

  subscribe(listener: (change: CoordinatorChange) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(change: CoordinatorChange) {
    for (const listener of this.listeners) {
      try {
        listener(change)
      } catch (error) {
        console.warn('[coordinators] subscriber failed', error)
      }
    }
  }

  linkedProjects(nodeId: string, kind: 'chat' | 'task', id: number) {
    return this.db
      .prepare(
        `SELECT logical_project_id logicalProjectId, chat_id chatId FROM logical_project_links
      JOIN coordinators ON owner_kind='project' AND owner_key=logical_project_id
      WHERE project_node_id=? AND target_node_id=? AND target_kind=? AND target_id=?`,
      )
      .all(nodeId, nodeId, kind, id) as { logicalProjectId: string; chatId: number }[]
  }

  /** The project a Board card belongs to: its own link, else its parent's. Archived projects don't count. */
  projectOfTask(
    nodeId: string,
    task: { id: number; parentTaskId: number | null },
  ): { logicalProjectId: string; name: string } | undefined {
    const find = this.db.prepare(`SELECT p.id logicalProjectId, p.name FROM logical_project_links l
      JOIN logical_projects p ON p.id=l.logical_project_id
      WHERE l.project_node_id=? AND l.target_node_id=? AND l.target_kind='task' AND l.target_id=? AND p.archived_at IS NULL
      ORDER BY l.created_at LIMIT 1`)
    const own =
      find.get(nodeId, nodeId, task.id) ??
      (task.parentTaskId != null ? find.get(nodeId, nodeId, task.parentTaskId) : undefined)
    return own as { logicalProjectId: string; name: string } | undefined
  }

  write<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  /** What the chat's provider session was started with and told since (see coordinator/session.ts). */
  sessionState(chatId: number): string | null {
    const row = this.db.prepare('SELECT coordinator_profile_hash state FROM chats WHERE id=?').get(chatId) as
      { state: string | null } | undefined
    return row?.state ?? null
  }

  saveSessionState(chatId: number, state: string) {
    this.db.prepare('UPDATE chats SET coordinator_profile_hash=? WHERE id=?').run(state, chatId)
  }

  /** The next turn starts a new provider session. */
  dropSession(chatId: number) {
    this.db.prepare('UPDATE chats SET session_id=NULL WHERE id=?').run(chatId)
  }

  owner(chatId: number): CoordinatorOwner | undefined {
    const row = this.db
      .prepare('SELECT owner_kind kind, owner_key key FROM coordinators WHERE chat_id=?')
      .get(chatId) as { kind: CoordinatorOwner['kind']; key: string } | undefined
    if (!row) return
    if (row.kind === 'project') return { kind: row.kind, logicalProjectId: row.key }
    if (row.kind === 'bot') return { kind: row.kind, botId: Number(row.key) }
    throw new CoordinatorError('coordinator_unavailable', 404)
  }

  heartbeat(chatId: number) {
    const row = this.db
      .prepare("SELECT id FROM cronjobs WHERE coordinator_chat_id=? AND task_type='bot-heartbeat'")
      .get(chatId) as { id: number } | undefined
    return row && this.storage.getCronjobById(row.id)
  }

  botChannels(chatId: number) {
    const owner = this.owner(chatId)
    if (owner?.kind !== 'bot') throw new CoordinatorError('bot_unavailable', 404)
    this.bot(owner.botId)
    return this.db
      .prepare(
        `SELECT c.id, c.name, c.project_id projectId FROM channels c
      JOIN channel_members m ON c.id = m.channel_id WHERE m.agent_id = ? AND c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE`,
      )
      .all(owner.botId) as import('@shared/coordinators').BotChannel[]
  }

  bot(id: number) {
    const bot = this.storage.getAgent(id)
    if (!bot || bot.hidden) throw new CoordinatorError('bot_unavailable', 404)
    return bot
  }

  botChat(botId: number) {
    const row = this.db
      .prepare("SELECT chat_id id FROM coordinators WHERE owner_kind='bot' AND owner_key=?")
      .get(String(botId)) as { id: number } | undefined
    return row?.id
  }

  openBot(id: number) {
    return this.write(() => {
      const bot = this.bot(id)
      const existing = this.botChat(id)
      if (existing) return existing
      const now = Date.now()
      const chatId = this.storage.createChat({
        tp: 'chat',
        updatedAt: now,
        title: bot.name,
        providerId: bot.provider,
        model: bot.model === 'default' ? undefined : bot.model || undefined,
        thinkingLevel: bot.thinkingLevel || undefined,
        metadata: { modeId: bot.permissionMode || undefined },
      })
      this.db.prepare("INSERT INTO coordinators VALUES (?, 'bot', ?, ?)").run(chatId, String(id), now)
      return chatId
    })
  }

  private project(nodeId: string, row: ProjectRow): LogicalProject {
    const { chatId, workspaceId, archivedAt, pullPolicyJson, ...details } = row
    const links = this.db
      .prepare(
        `SELECT link_id linkId, target_node_id nodeId, target_kind kind, target_id id,
      coalesce(chat_origin, 'manual') origin FROM logical_project_links
      WHERE project_node_id=? AND logical_project_id=? ORDER BY created_at, link_id`,
      )
      .all(nodeId, row.logicalProjectId) as (ResourceRef & Pick<ProjectLink, 'linkId' | 'origin'>)[]
    return {
      ...details,
      pullPolicy: pullPolicyJson ? JSON.parse(pullPolicyJson) : undefined,
      archived: archivedAt != null,
      workspaceId: workspaceId ?? undefined,
      coordinatorRef: { nodeId, chatId, owner: { kind: 'project', logicalProjectId: row.logicalProjectId } },
      links: links.map(({ linkId, origin, ...target }) => ({ linkId, origin, target })),
    }
  }

  list(nodeId: string, archived?: boolean) {
    const rows = this.db
      .prepare(projectQuery + ' WHERE (? IS NULL OR (p.archived_at IS NOT NULL)=?) ORDER BY p.updated_at DESC,p.id')
      .all(archived == null ? null : Number(archived), Number(archived ?? false)) as ProjectRow[]
    return rows.map((row) => this.project(nodeId, row))
  }

  get(nodeId: string, id: string, active = false) {
    const row = this.db.prepare(projectQuery + ' WHERE p.id=?').get(id) as ProjectRow | undefined
    if (!row) throw new CoordinatorError('project_not_found', 404)
    if (active && row.archivedAt != null) throw new CoordinatorError('project_archived')
    return this.project(nodeId, row)
  }

  independentChat(nodeId: string, id: number) {
    const chat = this.storage.getChatMeta(id)
    if (
      !chat ||
      chat.tp !== 'chat' ||
      chat.metadata?.externalAgent ||
      chat.metadata?.assistantSpec ||
      chat.metadata?.workflowAgent ||
      this.owner(id) ||
      this.storage.getChatScope(id)
    ) {
      throw new CoordinatorError('incompatible_chat')
    }
    if (
      this.db
        .prepare("SELECT 1 FROM logical_project_links WHERE target_kind='chat' AND target_node_id=? AND target_id=?")
        .get(nodeId, id)
    )
      throw new CoordinatorError('chat_in_other_project')
    return chat
  }

  create(nodeId: string, input: CreateLogicalProject | ProjectFromChat, verified = false) {
    return this.write(() => {
      const id = input.logicalProjectId
      const fingerprint = digest(input)
      const existing = this.db.prepare('SELECT creation_hash FROM logical_projects WHERE id=?').get(id) as
        { creation_hash: string } | undefined
      if (existing) {
        if (existing.creation_hash !== fingerprint) throw new CoordinatorError('project_id_conflict')
        return this.get(nodeId, id)
      }
      const now = Date.now()
      const fromChat = 'chatId' in input
      const workspaceId = fromChat ? this.independentChat(nodeId, input.chatId).workspaceId : input.workspaceId
      const workspace = workspaceId ? this.storage.getWorkspace(workspaceId) : null
      if (workspaceId && !workspace) throw new CoordinatorError('workspace_unavailable', 422)
      this.db
        .prepare(
          `INSERT INTO logical_projects (id,name,description,instructions,created_at,updated_at,creation_hash)
        VALUES (?,?,?,?,?,?,?)`,
        )
        .run(id, input.name, input.description ?? '', input.instructions ?? '', now, now, fingerprint)
      const chatId = fromChat
        ? input.chatId
        : this.storage.createChat({
            tp: 'chat',
            title: input.name,
            providerId: input.providerId,
            model: input.model === 'default' ? undefined : input.model,
            thinkingLevel: input.effort,
            metadata: { modeId: input.permissionMode },
            updatedAt: now,
          })
      if (fromChat && workspace) {
        this.db.prepare('UPDATE chats SET workspace_id=NULL, session_id=NULL WHERE id=?').run(chatId)
      }
      this.db.prepare("INSERT INTO coordinators VALUES (?, 'project', ?, ?)").run(chatId, id, now)
      const repositories = fromChat ? [] : [...(input.repositories ?? [])]
      if (workspace) repositories.push({ kind: 'repository', nodeId, id: workspace.projectId })
      for (const target of repositories) {
        if (target.kind !== 'repository') throw new CoordinatorError('invalid_repository', 400)
        this.link(
          nodeId,
          id,
          target.nodeId === 'local' ? { ...target, nodeId } : target,
          randomUUID(),
          'manual',
          verified,
        )
      }
      return this.get(nodeId, id)
    })
  }

  update(nodeId: string, id: string, input: UpdateLogicalProject) {
    return this.write(() => {
      const p = this.get(nodeId, id)
      if (input.version !== p.version) throw new CoordinatorError('version_conflict')
      const now = Date.now()
      // The archive time records the change to archived. Other edits keep it, restoring clears it.
      const archivedAt = this.db.prepare('SELECT archived_at FROM logical_projects WHERE id=?').pluck().get(id) as
        number | null
      const archived = input.archived ?? p.archived
      this.db
        .prepare(
          `UPDATE logical_projects SET name=?,description=?,instructions=?,archived_at=?,
        updated_at=?,version=version+1 WHERE id=? AND version=?`,
        )
        .run(
          input.name ?? p.name,
          input.description ?? p.description,
          input.instructions ?? p.instructions,
          archived ? (archivedAt ?? now) : null,
          now,
          id,
          input.version,
        )
      if (input.pullPolicy) {
        this.db
          .prepare('UPDATE logical_projects SET pull_policy=? WHERE id=?')
          .run(JSON.stringify(input.pullPolicy), id)
        this.db
          .prepare(
            `UPDATE pull_watches SET next_at=0, notice=NULL,
          cursor=CASE WHEN ? THEN json_remove(cursor,'$.seen') ELSE cursor END
          WHERE policy IS NULL AND next_at < ?
          AND link_id IN (SELECT link_id FROM logical_project_links WHERE project_node_id=? AND logical_project_id=?)`,
          )
          .run(Number(!input.pullPolicy.watch || !input.pullPolicy.addressReviews), Number.MAX_SAFE_INTEGER, nodeId, id)
      }
      return this.get(nodeId, id)
    })
  }

  link(
    nodeId: string,
    id: string,
    target: ResourceRef,
    linkId: string,
    origin: ProjectLink['origin'] = 'manual',
    verified = false,
  ): ProjectLink {
    const local = target.nodeId === nodeId
    if (!local && !verified) throw new CoordinatorError('remote_link_unavailable', 422)
    const project = this.get(nodeId, id, origin === 'manual')
    const existing = project.links.find(
      (link) =>
        link.target.kind === target.kind && link.target.id === target.id && link.target.nodeId === target.nodeId,
    )
    if (existing && existing.origin === origin) return existing
    if (
      this.db
        .prepare('SELECT 1 FROM coordinator_operations WHERE source_node_id=? AND invocation_key=?')
        .get(nodeId, 'revoke/' + linkId)
    )
      throw new CoordinatorError('link_revoked')
    if (existing || this.db.prepare('SELECT 1 FROM logical_project_links WHERE link_id=?').get(linkId)) {
      throw new CoordinatorError('link_conflict')
    }
    if (local && target.kind === 'repository' && !this.storage.getProject(target.id))
      throw new CoordinatorError('repository_not_found', 404)
    if (target.kind === 'task' && !this.storage.taskGet(target.id)) throw new CoordinatorError('task_not_found', 404)
    if (local && target.kind === 'bot') this.bot(target.id)
    if (local && target.kind === 'chat' && origin === 'manual') this.independentChat(nodeId, target.id)
    const chat = target.kind === 'chat'
    this.db
      .prepare(
        `INSERT INTO logical_project_links (project_node_id,logical_project_id,target_node_id,target_kind,
      target_id,link_id,chat_origin,coordinator_chat_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        nodeId,
        id,
        target.nodeId,
        target.kind,
        target.id,
        linkId,
        chat ? origin : null,
        chat ? project.coordinatorRef.chatId : null,
        Date.now(),
      )
    return { target, linkId, origin }
  }

  createTask(nodeId: string, id: string, input: CreateProjectTask, actor: 'human' | 'agent') {
    return this.write(() => {
      const project = this.get(nodeId, id, true)
      const { operationId, repositoryId, sourceLinkId, title, description, parentTaskId, blockedBy } = input
      const hash = digest({ id, actor, repositoryId, sourceLinkId, title, description, parentTaskId, blockedBy })
      const previous = this.db
        .prepare(
          'SELECT payload_hash hash, task_id taskId FROM project_task_receipts WHERE node_id=? AND operation_id=?',
        )
        .get(nodeId, operationId) as { hash: string; taskId: number } | undefined
      if (previous) {
        if (previous.hash !== hash) throw new CoordinatorError('operation_conflict')
        return { taskId: previous.taskId, created: false }
      }
      if (
        !project.links.some(
          ({ target }) => target.kind === 'repository' && target.nodeId === nodeId && target.id === repositoryId,
        ) ||
        !this.storage.getProject(repositoryId)
      )
        throw new CoordinatorError('repository_not_linked', 403)
      const source = project.links.find((link) => link.linkId === sourceLinkId)?.target
      if (
        sourceLinkId &&
        (source?.kind !== 'chat' || source.nodeId !== nodeId || !this.storage.getChatMeta(source.id))
      ) {
        throw new CoordinatorError('thread_not_linked', 403)
      }
      const parent = parentTaskId ? this.storage.taskGet(parentTaskId) : null
      if (parentTaskId) {
        if (!parent || this.projectOfTask(nodeId, parent)?.logicalProjectId !== id)
          throw new CoordinatorError('task_not_linked', 403)
        // The board nests one level, within one repository, and a spec splits its own work.
        if (
          parent.parentTaskId != null ||
          parent.projectId !== repositoryId ||
          parent.specStage != null ||
          parent.archivedAt != null
        ) {
          throw new CoordinatorError(
            'invalid_parent_task',
            422,
            'The parent has to be an open top-level card of the same repository.',
          )
        }
      }
      for (const blocker of blockedBy ?? []) {
        const card = this.storage.taskGet(blocker)
        if (!card || card.projectId !== repositoryId || this.projectOfTask(nodeId, card)?.logicalProjectId !== id) {
          throw new CoordinatorError(
            'invalid_blocker',
            422,
            `blockedBy: ${blocker} is not a card of this repository on this project.`,
          )
        }
      }
      const task = this.storage.taskCreate({
        projectId: repositoryId,
        title,
        description,
        parentTaskId: parent?.id,
        blockedBy,
        createdBy: actor,
        sourceChatId: source?.id,
        actorName: actor === 'agent' ? project.name : undefined,
      })
      // A sub-task is on the project through its parent.
      if (!parent) this.link(nodeId, id, { kind: 'task', nodeId, id: task.id }, randomUUID())
      this.db
        .prepare('INSERT INTO project_task_receipts (node_id, operation_id, payload_hash, task_id) VALUES (?,?,?,?)')
        .run(nodeId, operationId, hash, task.id)
      return { taskId: task.id, created: true }
    })
  }

  unlink(nodeId: string, id: string, linkId: string) {
    const project = this.get(nodeId, id, true)
    const link = project.links.find((item) => item.linkId === linkId)
    if (!link) return
    if (link.origin !== 'manual') throw new CoordinatorError('dispatched_thread')
    if (
      link.target.nodeId === nodeId &&
      link.target.kind === 'repository' &&
      project.workspaceId &&
      this.storage.getWorkspace(project.workspaceId)?.projectId === link.target.id
    )
      throw new CoordinatorError('workspace_in_use')
    if (link.target.kind === 'chat') {
      const now = Date.now()
      this.db
        .prepare(
          `INSERT INTO coordinator_operations (source_node_id,operation_id,kind,payload_hash,coordinator_node_id,
        coordinator_chat_id,target_node_id,target_chat_id,invocation_key,state,created_at,updated_at)
        VALUES (?,?,'revoke',?,?,?,?,?,?,?, ?,?)`,
        )
        .run(
          nodeId,
          randomUUID(),
          digest(link),
          nodeId,
          project.coordinatorRef.chatId,
          link.target.nodeId,
          link.target.id,
          'revoke/' + linkId,
          link.target.nodeId === nodeId ? 'done' : 'pending',
          now,
          now,
        )
    }
    this.db.prepare('DELETE FROM logical_project_links WHERE link_id=?').run(linkId)
  }

  operation(nodeId: string, chatId: number, operationId: string, input: DispatchInput): DispatchReceipt | undefined
  operation(nodeId: string, chatId: number, operationId: string, input: WorkActionInput): WorkActionReceipt | undefined
  operation(nodeId: string, chatId: number, operationId: string): DispatchReceipt | WorkActionReceipt | undefined
  operation(
    nodeId: string,
    chatId: number,
    operationId: string,
    input?: DispatchInput | WorkActionInput,
  ): DispatchReceipt | WorkActionReceipt | undefined {
    const row = this.db
      .prepare(
        `SELECT coordinator_chat_id parent, target_node_id node, target_chat_id child, request_id request,
      payload_hash hash, kind, state, outcome FROM coordinator_operations WHERE source_node_id=? AND operation_id=?`,
      )
      .get(nodeId, operationId) as
      | {
          parent: number
          node: string
          child: number | null
          request: string | null
          hash: string
          kind: string
          state: string
          outcome: string | null
        }
      | undefined
    if (!row) return
    const kind = input && ('action' in input ? input.action : 'dispatch')
    if (row.parent !== chatId || (input && (kind !== row.kind || row.hash !== digest(input)))) {
      throw new CoordinatorError('operation_conflict')
    }
    const chat = row.child ? { nodeId: row.node, chatId: row.child } : undefined
    if (row.kind !== 'dispatch') {
      if (!chat || (row.kind !== 'send' && row.kind !== 'stop')) return
      const result: WorkActionReceipt = {
        operationId,
        chat,
        state: row.state === 'claimed' ? 'pending' : (row.state as WorkActionReceipt['state']),
        requestId: row.request ?? undefined,
        ...(row.outcome ? JSON.parse(row.outcome) : {}),
      }
      return result
    }
    if (row.state === 'accepted' && chat && row.request)
      return {
        state: 'accepted',
        operationId,
        chat,
        requestId: row.request,
        workspaceId: row.outcome
          ? Number(row.outcome)
          : row.node === nodeId
            ? this.storage.getChatMeta(chat.chatId)?.workspaceId
            : undefined,
      }
    if (row.state === 'cancelled') return { state: 'failed', operationId, code: row.outcome ?? 'cancelled' }
    if (row.state === 'failed') return { state: 'failed', operationId, chat, code: row.outcome ?? 'dispatch_failed' }
    return { state: row.state === 'uncertain' ? 'uncertain' : 'pending', operationId, chat }
  }

  stageDispatch(nodeId: string, parent: number, operationId: string, row: object) {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO coordinator_operations (source_node_id,operation_id,kind,payload_hash,coordinator_node_id,
      coordinator_chat_id,target_node_id,state,payload,created_at,updated_at)
      VALUES (?,?,'dispatch',?,?,?,?,'awaiting_confirmation',?,?,?)`,
      )
      .run(nodeId, operationId, digest(row), nodeId, parent, nodeId, JSON.stringify(row), now, now)
  }

  confirmDispatch(
    nodeId: string,
    parent: number,
    operationId: string,
    choice: PreparedDispatch | 'skipped' | 'cancelled',
  ) {
    const skip = typeof choice === 'string'
    const result = this.db
      .prepare(
        `UPDATE coordinator_operations SET state=?, payload_hash=coalesce(?,payload_hash),
      payload=?,outcome=?,updated_at=? WHERE source_node_id=? AND coordinator_chat_id=? AND operation_id=?
      AND kind='dispatch' AND state='awaiting_confirmation'`,
      )
      .run(
        skip ? 'cancelled' : 'pending',
        skip ? null : digest(choice.input),
        skip ? null : JSON.stringify(choice),
        skip ? choice : null,
        Date.now(),
        nodeId,
        parent,
        operationId,
      )
    if (!result.changes) throw new CoordinatorError('confirmation_expired')
  }

  takeDispatch(nodeId: string, parent: number, operationId: string) {
    return this.write(() => {
      const row = this.db
        .prepare(
          `SELECT payload FROM coordinator_operations WHERE source_node_id=?
        AND coordinator_chat_id=? AND operation_id=? AND kind='dispatch' AND state='pending'
        AND target_chat_id IS NULL AND payload IS NOT NULL`,
        )
        .get(nodeId, parent, operationId) as { payload: string } | undefined
      if (!row) return
      const prepared = JSON.parse(row.payload) as PreparedDispatch
      this.db
        .prepare(
          `UPDATE coordinator_operations SET state='claimed',target_node_id=?,payload=NULL,updated_at=?
        WHERE source_node_id=? AND operation_id=?`,
        )
        .run(prepared.input.place.nodeId, Date.now(), nodeId, operationId)
      return prepared
    })
  }

  claim(nodeId: string, chatId: number, input: DispatchInput | WorkActionInput) {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO coordinator_operations (source_node_id, operation_id, kind, payload_hash, coordinator_node_id,
      coordinator_chat_id,target_node_id,target_chat_id,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'claimed',?,?)`,
      )
      .run(
        nodeId,
        input.operationId,
        'action' in input ? input.action : 'dispatch',
        digest(input),
        nodeId,
        chatId,
        'target' in input ? input.target.nodeId : input.place.nodeId,
        'target' in input ? input.target.chatId : null,
        now,
        now,
      )
  }

  actionReceipt(nodeId: string, result: WorkActionReceipt) {
    const { state, requestId, delivery, code, operationId } = result
    this.db
      .prepare(
        `UPDATE coordinator_operations SET state=?,request_id=?,outcome=?,updated_at=?
      WHERE source_node_id=? AND operation_id=? AND kind IN ('send','stop')`,
      )
      .run(state, requestId ?? null, JSON.stringify({ delivery, code }), Date.now(), nodeId, operationId)
    return result
  }

  receipt(nodeId: string, value: DispatchReceipt) {
    this.db
      .prepare(
        `UPDATE coordinator_operations SET state=?,target_chat_id=?,request_id=?,outcome=?,updated_at=?
      WHERE source_node_id=? AND operation_id=? AND kind='dispatch'`,
      )
      .run(
        value.state,
        value.chat?.chatId ?? null,
        value.state === 'accepted' ? value.requestId : null,
        value.state === 'failed'
          ? value.code
          : value.state === 'accepted' && value.workspaceId
            ? String(value.workspaceId)
            : null,
        Date.now(),
        nodeId,
        value.operationId,
      )
  }

  // A process exit between claiming an operation and storing its provider receipt
  // leaves no safe automatic retry. Preserve the original child reference.
  recoverOperations() {
    this.db
      .prepare(
        `UPDATE coordinator_operations SET state='uncertain',updated_at=?
      WHERE kind IN ('dispatch','send','stop') AND (state='claimed' OR
        (state='pending' AND (kind<>'dispatch' OR target_chat_id IS NOT NULL OR payload IS NULL)))`,
      )
      .run(Date.now())
    this.db
      .prepare(
        `UPDATE coordinator_operations SET state='cancelled',outcome='confirmation_expired',payload=NULL,
      updated_at=? WHERE kind='dispatch' AND state='awaiting_confirmation'`,
      )
      .run(Date.now())
    return this.db
      .prepare(
        `SELECT source_node_id nodeId,coordinator_chat_id parent,operation_id operationId
      FROM coordinator_operations WHERE kind='dispatch' AND state='pending' AND target_chat_id IS NULL
      AND payload IS NOT NULL ORDER BY created_at`,
      )
      .all() as { nodeId: string; parent: number; operationId: string }[]
  }

  /** Chats a bot executes or its home started. Two indexed lookups; an OR here would scan every delegated chat. */
  botThreads(botId: number, homeChatId: number) {
    return this.db
      .prepare(
        `SELECT id FROM chats WHERE tp='subagent' AND json_extract(metadata,'$.externalAgent.botId')=?
      UNION SELECT id FROM chats WHERE tp='subagent' AND json_extract(metadata,'$.externalAgent.parentChatId')=?`,
      )
      .pluck()
      .all(botId, homeChatId) as number[]
  }

  usesBot(botId: number) {
    return (
      !!this.botChat(botId) ||
      !!this.db
        .prepare(
          `SELECT 1 FROM chats WHERE tp='subagent'
      AND json_extract(metadata,'$.externalAgent.botId')=? LIMIT 1`,
        )
        .get(botId)
    )
  }

  usesWorkspace(id: number) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM chats h WHERE workspace_id=? AND
      (id IN (SELECT chat_id FROM coordinators) OR (json_extract(h.metadata,'$.externalAgent.operationId') IS NOT NULL
        AND json_extract(h.metadata,'$.externalAgent.lastTurn.status') IN ('running','queued'))) LIMIT 1`,
      )
      .get(id)
  }

  /** Any chat, including a coordinator's main chat, that runs in this workspace. */
  /**
   * Whether anything that still runs in a workspace points at it, so an unused-worktree
   * cleanup must keep it. Covers chats, tasks (any status: a done task still shows its
   * worktree), scheduled jobs and canvas workflows (disabled ones too: they can be
   * re-enabled). Notifications are history and do not count.
   */
  workspaceReferenced(id: number) {
    return !!this.db
      .prepare(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM chats WHERE workspace_id=@id)
      OR EXISTS (SELECT 1 FROM tasks WHERE workspace_id=@id)
      OR EXISTS (SELECT 1 FROM cronjobs WHERE workspace_id=@id)
      OR EXISTS (SELECT 1 FROM canvas_workflows WHERE workspace_id=@id)`,
      )
      .get({ id })
  }

  /** The project a dispatched mirror chat runs for, when its remote link still exists. */
  mirroredProject(remote: { nodeId: string; chatId: number }, selfNode: string, chatId: number, linkId: string) {
    return this.db
      .prepare(
        `SELECT logical_project_id logicalProjectId FROM logical_project_links
      WHERE project_node_id=? AND coordinator_chat_id=? AND target_node_id=? AND target_id=? AND link_id=? AND chat_origin='dispatched'`,
      )
      .get(remote.nodeId, remote.chatId, selfNode, chatId, linkId) as { logicalProjectId: string } | undefined
  }

  /** A trigger run's state, and whether its rule is still enabled at the revision that started it. */
  triggerRun(operationId: string): TriggerRunState | undefined {
    const row = this.db
      .prepare(
        `SELECT r.state,t.enabled,r.revision=t.revision AS current
      FROM trigger_runs r JOIN triggers t ON t.id=r.trigger_id WHERE operation_id=?`,
      )
      .get(operationId) as { state: string; enabled: number; current: number } | undefined
    return row && { state: row.state, enabled: !!row.enabled, current: !!row.current }
  }

  attachTriggerChat(operationId: string, chatId: number) {
    this.db.prepare('UPDATE trigger_runs SET child_chat_id=? WHERE operation_id=?').run(chatId, operationId)
  }

  /** Whether `chatId` still runs a live trigger: rule enabled, same revision, run not finished. */
  triggerRunActive(chatId: number, operationId: string | undefined) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM trigger_runs r JOIN triggers t ON r.trigger_id=t.id
      WHERE r.child_chat_id=? AND r.operation_id=? AND t.enabled=1 AND r.revision=t.revision
      AND r.state IN ('starting','running')`,
      )
      .get(chatId, operationId)
  }

  /** A thread link's stored delivery JSON (summary, PRs, changes). */
  linkDelivery(linkId: string): string | undefined {
    const row = this.db.prepare('SELECT delivery FROM logical_project_links WHERE link_id=?').get(linkId) as
      { delivery?: string | null } | undefined
    return row?.delivery ?? undefined
  }

  saveLinkDelivery(linkId: string, delivery: string) {
    this.db.prepare('UPDATE logical_project_links SET delivery=? WHERE link_id=?').run(delivery, linkId)
  }

  pullWatches(linkId: string) {
    return this.db.prepare('SELECT url,policy,notice FROM pull_watches WHERE link_id=?').all(linkId) as PullWatchRow[]
  }

  addPullWatch(linkId: string, url: string) {
    this.db.prepare('INSERT OR IGNORE INTO pull_watches(link_id,url) VALUES (?,?)').run(linkId, url)
  }

  /**
   * Set a PR's own watch policy (null = project default). The review cursor
   * resets only when what is watched changes, so seen comments stay seen.
   */
  setPullWatch(linkId: string, url: string, policy: string | null) {
    this.db
      .prepare(
        `INSERT INTO pull_watches(link_id,url,policy) VALUES (?,?,?)
      ON CONFLICT(link_id,url) DO UPDATE SET policy=excluded.policy,notice=NULL,next_at=0,
        cursor=CASE WHEN json_extract(policy,'$.addressReviews') IS json_extract(excluded.policy,'$.addressReviews')
                    AND json_extract(policy,'$.watch') IS json_extract(excluded.policy,'$.watch') THEN cursor ELSE json_remove(cursor,'$.seen') END`,
      )
      .run(linkId, url, policy)
  }

  removeChatLinks(chatId: number) {
    if (this.owner(chatId)) throw new CoordinatorError('coordinator_in_use')
    return this.db
      .prepare(
        `DELETE FROM logical_project_links WHERE target_kind='chat' AND target_id=?
      AND target_node_id=project_node_id RETURNING logical_project_id logicalProjectId`,
      )
      .get(chatId) as { logicalProjectId: string } | undefined
  }
}
