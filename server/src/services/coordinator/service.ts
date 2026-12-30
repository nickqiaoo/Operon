import { threadDelivery } from './delivery.js'
import { DELEGATION_NODE_ID } from '@shared/delegations'
import { threadTitle } from '@shared/thread-title'
import { removeUntouchedWorktree, type WorktreeKeptReason } from './worktree-cleanup.js'
import {
  callPeer,
  fetchRemoteCatalog,
  mirrorFor,
  mirrorLink,
  peerProject,
  preparePeer,
  reconcile,
  rejection,
  savePeerReceipt,
  type PeerDispatch,
} from './remote.js'
import { broadcastTask } from '../task-events.js'
import { waitForTaskTitle } from '../task-title.js'
import {
  assertConversationDispatch,
  bindTaskConversation,
  taskConversationFiles,
  taskConversationPrompt,
  taskWorkspace,
} from '../task-conversation.js'
import { randomUUID } from 'node:crypto'
import type {
  CoordinatorOwner,
  CoordinatorWork,
  CreateProjectTask,
  ProjectTaskSummary,
  DispatchInput,
  DispatchReceipt,
  OpenCoordinator,
  ResourceRef,
  WorkItem,
  WorkActionInput,
  WorkActionReceipt,
  ProjectLink,
} from '@shared/coordinators'
import { CoordinatorError, type CoordinatorStore, type PreparedDispatch } from '../../storage/coordinators.js'
import { getChatTurnStatus, isChatTurnBusy } from '../ai/chat-turn-lifecycle.js'
import { listPendingApprovals } from '../ai/chat-pending-input.js'
import { abortChat } from '../ai/session-ops.js'
import { enqueueDirect, sendDirect, type QueuedAction } from '../direct-messages.js'
import type { ChatMeta } from '../../types/chat.js'
import type { Task } from '../../types/task.js'
import { getProviders } from '../ai/providers.js'
import {
  allocateExternalChat,
  externalAgentView,
  ownedBy,
  resolveAgentConfig,
  startExternalChat,
} from '../external-agent.js'
import { provisionWorkspace } from '../workspace-provision.js'
import { getHeadSha, isGitRepo } from '../git.js'
import type { Workspace } from '../../types/project.js'
import { readRules } from './rules.js'
import { pauseThread } from './thread-peers.js'
import { childDirectory, coordinatorCwd, coordinatorDirectory, coordinatorRoot, workspaceFor } from './runtime.js'

export function assertIdle(chatId: number) {
  if (isChatTurnBusy(chatId) || listPendingApprovals(chatId).length) throw new CoordinatorError('chat_busy')
}

/**
 * Undo a worktree a dispatch created when the dispatch failed before any chat
 * received it. Returns why it was kept instead: a chat or coordinator uses it,
 * it has commits or changes, or its repository is gone. A failed Git command
 * also keeps it, since the check cannot be trusted then.
 */
/** Undo a failed dispatch's new worktree when it is provably untouched; otherwise say why it stays. */
export async function discardUnusedWorktree(
  store: CoordinatorStore,
  ws: Workspace,
  base: string,
): Promise<WorktreeKeptReason | undefined> {
  return removeUntouchedWorktree(ws, base, {
    repositoryRoot: store.storage.getProject(ws.projectId)?.rootPath,
    referenced: () => store.workspaceReferenced(ws.id),
    forget: () => store.storage.deleteWorkspace(ws.id),
  })
}

export class CoordinatorService {
  constructor(
    readonly store: CoordinatorStore,
    readonly nodeId: string,
  ) {}

  createTask(logicalProjectId: string, input: CreateProjectTask, actor: 'human' | 'agent') {
    const result = this.store.createTask(this.nodeId, logicalProjectId, input, actor)
    if (result.created) {
      broadcastTask(this.store.storage, result.taskId)
      this.store.publish({ type: 'links-changed', logicalProjectId })
    }
    return result
  }

  async open(owner: CoordinatorOwner): Promise<OpenCoordinator> {
    let title: string
    let chatId: number
    if (owner.kind === 'project') {
      const project = this.store.get(this.nodeId, owner.logicalProjectId, true)
      title = project.name
      chatId = project.coordinatorRef.chatId
    } else {
      title = this.store.bot(owner.botId).name
      chatId = this.store.openBot(owner.botId)
    }
    const chat = this.store.storage.getChatMeta(chatId)
    if (!chat) throw new CoordinatorError('missing_coordinator', 409)
    const cwd = coordinatorCwd(this.store, owner, chat.workspaceId)
    const git = await isGitRepo(cwd).catch(() => false)
    return {
      ref: { nodeId: this.nodeId, chatId, owner },
      title,
      rootCwd: chat.workspaceId ? coordinatorRoot(owner) : cwd,
      workspaceId: chat.workspaceId,
      cwd,
      git,
      providerId: chat.providerId,
    }
  }

  private allowed(
    parent: number | { nodeId: string; chatId: number },
    id: number,
    meta: ChatMeta,
    link: ProjectLink | undefined,
    writable: boolean,
  ) {
    const allowed: WorkItem['allowed'] = ['inspect']
    if (!writable || this.store.storage.getChatScope(id) || this.store.owner(id)) return allowed
    if (link?.origin === 'manual') {
      if (
        meta.tp !== 'chat' ||
        meta.metadata?.externalAgent ||
        meta.metadata?.workflowAgent ||
        meta.metadata?.assistantSpec
      )
        return allowed
    } else {
      const view = externalAgentView(id, meta)
      if (!view || !ownedBy(view, parent)) return allowed
    }
    if (!listPendingApprovals(id).length) allowed.push('send')
    if (getChatTurnStatus(id).active) allowed.push('stop')
    return allowed
  }

  private checkAction(parent: number, input: WorkActionInput, source?: string) {
    const { store, nodeId } = this
    const id = input.target.chatId
    if (input.target.nodeId !== nodeId) throw new CoordinatorError('remote_action_unavailable', 422)
    let link: ProjectLink | undefined
    if (source) {
      link = mirrorFor(store, nodeId, source, parent, input.linkId ?? '', id)
    } else {
      const owner = store.owner(parent)
      if (!owner) throw new CoordinatorError('coordinator_not_found', 404)
      if (owner.kind === 'bot') store.bot(owner.botId)
      else link = this.projectLink(parent, input)
      if (link?.linkId !== input.linkId) throw new CoordinatorError('invalid_link', 403)
    }
    const meta = store.storage.getChatMeta(id)
    if (!meta) throw new CoordinatorError('chat_not_found', 404)
    const allowed = this.allowed(source ? { nodeId: source, chatId: parent } : parent, id, meta, link, true)
    if (input.action === 'stop' && getChatTurnStatus(id).turnId !== input.expectedTurnId)
      throw new CoordinatorError('turn_changed')
    if (!allowed.includes(input.action)) throw new CoordinatorError('action_not_allowed', 403)
    if (input.action === 'send' && meta.workspaceId) workspaceFor(store, meta.workspaceId)
    return link?.origin !== 'manual'
  }

  private projectLink(parent: number, input: WorkActionInput) {
    const project = peerProject(this.store, this.nodeId, parent)
    const link = project.links.find(
      (l) =>
        l.linkId === input.linkId &&
        l.target.kind === 'chat' &&
        l.target.nodeId === input.target.nodeId &&
        l.target.id === input.target.chatId,
    )
    if (!link) throw new CoordinatorError('invalid_link', 403)
    return link
  }

  async act(parent: number, input: WorkActionInput, source?: string): Promise<WorkActionReceipt> {
    const { store } = this
    const nodeId = source ?? this.nodeId
    const { operationId, target: chat } = input
    const previous = store.operation(nodeId, parent, operationId, input)
    if (previous) {
      if (!source && chat.nodeId !== nodeId && ['uncertain', 'pending'].includes(previous.state)) {
        await reconcile(store, nodeId, parent, operationId)
        return store.operation(nodeId, parent, operationId, input) ?? previous
      }
      return previous
    }
    if (!source && chat.nodeId !== nodeId) {
      if (!DELEGATION_NODE_ID.test(chat.nodeId)) throw new CoordinatorError('invalid_machine', 422)
      this.projectLink(parent, input)
      store.claim(nodeId, parent, input)
      try {
        const result = await callPeer<WorkActionReceipt>(chat.nodeId, 'action', { parent, input })
        savePeerReceipt(store, nodeId, parent, chat.nodeId, operationId, result)
      } catch (error) {
        const refused = rejection(error)
        return store.actionReceipt(nodeId, {
          operationId,
          chat,
          state: refused ? 'failed' : 'uncertain',
          code: refused?.code,
        })
      }
      return store.operation(nodeId, parent, operationId, input)!
    }
    const dispatched = this.checkAction(parent, input, source)
    const finish = (outcome: Omit<WorkActionReceipt, 'operationId' | 'chat'>) =>
      store.actionReceipt(nodeId, { operationId, chat, ...outcome })
    if (input.action === 'stop') {
      store.claim(nodeId, parent, input)
      if (getChatTurnStatus(chat.chatId).turnId !== input.expectedTurnId)
        return finish({ state: 'failed', code: 'turn_changed' })
      const stopped = abortChat(chat.chatId)
      if (stopped) pauseThread(store, chat.chatId)
      return stopped
        ? finish({ state: 'accepted', delivery: 'stopped', requestId: input.expectedTurnId })
        : finish({ state: 'failed', code: 'stop_unavailable' })
    }
    const message: QueuedAction['message'] = {
      id: randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text: input.text }],
      metadata: dispatched ? { externalAgentDispatch: true } : undefined,
    }
    const data: QueuedAction = { kind: 'action', mode: 'auto', source, node: this.nodeId, parent, input, message }
    const key = store.write(() => {
      store.claim(nodeId, parent, input)
      return enqueueDirect(store, chat.chatId, data)
    })
    return this.sendQueued(key, data)
  }

  async sendQueued(key: string, data: QueuedAction): Promise<WorkActionReceipt> {
    const { parent, input, source } = data
    const { operationId, target: chat } = input
    const finish = (outcome: Omit<WorkActionReceipt, 'operationId' | 'chat'>) =>
      this.store.actionReceipt(source ?? data.node, { operationId, chat, ...outcome })
    try {
      let receipt: WorkActionReceipt | undefined
      await sendDirect(
        this.store,
        chat.chatId,
        key,
        data,
        () => this.checkAction(parent, input, source),
        (result) => {
          const { delivery } = result
          const state = delivery === 'unknown' ? 'uncertain' : delivery === 'cancelled' ? 'failed' : 'accepted'
          receipt = finish({ state, delivery, requestId: result.requestId, code: result.error })
        },
      )
      return receipt!
    } catch (error) {
      if (error instanceof CoordinatorError) return finish({ state: 'failed', code: error.code })
      return finish({ state: 'uncertain', delivery: 'unknown', code: 'delivery_unconfirmed' })
    }
  }

  peerWork(source: string, parent: number, links: { linkId: string; chatId: number }[]): WorkItem[] {
    const { nodeId, store } = this
    const items: WorkItem[] = []
    for (const { linkId, chatId } of links) {
      const link = mirrorFor(store, nodeId, source, parent, linkId, chatId)
      const meta = store.storage.getChatMeta(chatId)
      if (!meta) continue
      const owner = { nodeId: source, chatId: parent }
      const view = externalAgentView(chatId, meta)
      if (link.origin === 'dispatched' && (!view || !ownedBy(view, owner) || view.operationId !== linkId)) continue
      const turn = getChatTurnStatus(chatId)
      const state = listPendingApprovals(chatId).length
        ? 'needs_input'
        : turn.active || view?.status === 'queued' || view?.status === 'running'
          ? 'working'
          : (view?.status ?? 'idle')
      items.push({
        linkId,
        chat: { nodeId, chatId },
        title: view?.description || meta.title || 'Conversation',
        workspaceId: meta.workspaceId,
        providerId: meta.providerId,
        model: meta.model,
        botId: view?.botId,
        state,
        turnId: turn.turnId ?? view?.turnId,
        observedAt: meta.updatedAt,
        sources: [link.target],
        allowed: this.allowed(owner, chatId, meta, link, true),
        ...threadDelivery(store, linkId, chatId, turn.active),
        error: view?.error,
      })
    }
    return items
  }

  async workAll(chatId: number): Promise<CoordinatorWork> {
    const { nodeId, store } = this
    const work = this.work(chatId)
    if (store.owner(chatId)?.kind !== 'project') return work
    const project = peerProject(store, nodeId, chatId, false)
    const machines = new Set(
      project.links.filter((l) => l.target.kind === 'chat' && l.target.nodeId !== nodeId).map((l) => l.target.nodeId),
    )
    await Promise.all(
      [...machines].map(async (target) => {
        const links = project.links
          .filter((l) => l.target.kind === 'chat' && l.target.nodeId === target)
          .map((l) => ({ linkId: l.linkId, chatId: l.target.id }))
        try {
          const items = await callPeer<WorkItem[]>(target, 'work', { parent: chatId, links })
          const current = peerProject(store, nodeId, chatId, false)
          for (const item of items) {
            if (
              item.chat.nodeId !== target ||
              !current.links.some(
                (l) =>
                  l.linkId === item.linkId &&
                  l.target.kind === 'chat' &&
                  l.target.nodeId === target &&
                  l.target.id === item.chat.chatId,
              )
            )
              continue
            work.items.push(current.archived ? { ...item, allowed: ['inspect'] } : item)
          }
        } catch {
          work.unavailableNodes.push(target)
        }
      }),
    )
    work.items.sort((a, b) => b.observedAt - a.observedAt)
    return work
  }

  work(chatId: number): CoordinatorWork {
    const { store, nodeId } = this
    const owner = store.owner(chatId)
    if (!owner) throw new CoordinatorError('coordinator_not_found', 404)
    const scopedSources = new Map<number, Pick<WorkItem, 'sourceLabel' | 'channelConversation'>>()
    const byChat = new Map<number, ResourceRef[]>()
    const add = (id: number, source: ResourceRef) => {
      const refs = byChat.get(id) ?? []
      if (!refs.some((ref) => ref.kind === source.kind && ref.id === source.id)) refs.push(source)
      byChat.set(id, refs)
    }
    const tasks: ProjectTaskSummary[] = []
    const addTask = (task: Task, linkId?: string) => {
      if (tasks.some((t) => t.id === task.id)) return
      const conversation =
        task.executionChatId != null && !store.storage.getChatScope(task.executionChatId)
          ? task.executionChatId
          : undefined
      tasks.push({
        id: task.id,
        number: task.number,
        repositoryId: task.projectId,
        title: task.title,
        status: task.status,
        archived: task.archivedAt != null,
        linkId,
        parentTaskId: task.parentTaskId ?? undefined,
        chatId: conversation,
      })
    }
    const direct = new Map<number, ProjectLink>()
    let archived = false
    if (owner.kind === 'project') {
      const project = store.get(nodeId, owner.logicalProjectId)
      archived = project.archived
      for (const link of project.links) {
        const { target } = link
        if (target.kind === 'chat' && target.nodeId === nodeId) {
          add(target.id, target)
          direct.set(target.id, link)
        }
        if (target.kind === 'task' && target.nodeId === nodeId) {
          const task = store.storage.taskGet(target.id)
          if (!task) continue
          addTask(task, link.linkId)
          if (task.executionChatId) {
            const binding = store.storage.getScopedChat(task.executionChatId)
            if (
              binding?.firstStartedAt &&
              binding.scopeKind === 'task' &&
              binding.scopeKey === String(task.id) &&
              binding.agentId === task.assignedAgentId
            ) {
              add(binding.id, target)
            }
          }
        }
      }
      // Sub-tasks are on the project through their parent, unless they have a link of their own.
      for (const { id } of [...tasks]) for (const child of store.storage.taskListChildren(id)) addTask(child)
    } else {
      store.bot(owner.botId)
      const bot: ResourceRef = { nodeId, kind: 'bot', id: owner.botId }
      for (const id of store.botThreads(owner.botId, chatId)) add(id, bot)
      for (const binding of store.storage.listScopedChats({ agentId: owner.botId })) {
        if (!binding.firstStartedAt) continue
        if (binding.scopeKind === 'task') {
          const task = store.storage.taskGet(Number(binding.scopeKey))
          if (task?.executionChatId !== binding.id || task.assignedAgentId !== binding.agentId) continue
          add(binding.id, { nodeId, kind: 'task', id: task.id })
        }
        const label =
          binding.scopeKind === 'app'
            ? store.storage.getChannel(Number(binding.scopeKey))?.name
            : binding.scopeDisplayName
        const channelConversation =
          binding.scopeKind === 'app' ||
          binding.scopeKind === 'thread' ||
          ((binding.scopeKind === 'slack' || binding.scopeKind === 'telegram') && binding.channelKind === 'channel')
        scopedSources.set(binding.id, {
          sourceLabel: label && binding.scopeKind === 'app' ? '#' + label : (label ?? undefined),
          channelConversation,
        })
        add(binding.id, bot)
      }
    }
    const items: WorkItem[] = []
    for (const [id, sources] of byChat) {
      const meta = store.storage.getChatMeta(id)
      if (!meta) continue
      const view = externalAgentView(id, meta)
      if (view?.worker && (owner.kind !== 'bot' || view.botId !== owner.botId || !ownedBy(view, chatId))) continue
      const turn = getChatTurnStatus(id)
      const state = listPendingApprovals(id).length
        ? 'needs_input'
        : turn.active || view?.status === 'queued' || view?.status === 'running'
          ? 'working'
          : (view?.status ?? 'idle')
      const link = direct.get(id)
      const allowed = this.allowed(chatId, id, meta, link, !archived && (owner.kind === 'bot' || !!link))
      const parentId = meta.metadata?.externalAgent?.parentChatId
      const parent = owner.kind === 'bot' && parentId ? store.owner(parentId) : undefined
      const source =
        parent?.kind === 'project'
          ? { sourceLabel: store.get(nodeId, parent.logicalProjectId).name }
          : scopedSources.get(id)
      const dispatchedByBot = owner.kind === 'bot' && view && !view.worker && ownedBy(view, chatId)
      const cwd =
        meta.metadata?.externalAgent?.separateDirectory && view && ownedBy(view, chatId)
          ? childDirectory(owner, id)
          : undefined
      items.push({
        cwd,
        ...(dispatchedByBot && { dispatchedByBot }),
        worker: view?.worker,
        summary: view?.lastTurn?.summary,
        ...(link && threadDelivery(store, link.linkId, id, turn.active)),
        ...source,
        chat: { nodeId, chatId: id },
        title: view?.description || meta.title || 'Conversation',
        workspaceId: meta.workspaceId,
        providerId: meta.providerId,
        model: meta.model,
        botId: view?.botId ?? sources.find((s) => s.kind === 'bot')?.id,
        turnId: turn.turnId ?? view?.turnId,
        state,
        observedAt: meta.updatedAt,
        allowed,
        sources,
        linkId: link?.linkId,
        error: state === 'failed' || state === 'interrupted' ? view?.error : undefined,
      })
    }
    items.sort((a, b) => b.observedAt - a.observedAt)
    if (owner.kind === 'project') return { tasks, items, unavailableNodes: [] }
    return {
      items: items.filter((item) => item.worker !== 'heartbeat'),
      heartbeatRuns: items.filter((item) => item.worker === 'heartbeat').slice(0, 10),
      unavailableNodes: [],
    }
  }

  private resolve(chatId: number, { place, assignee, worktree, directory, taskId }: DispatchInput) {
    const { store, nodeId } = this
    if (place.nodeId !== nodeId || (assignee.kind === 'bot' && assignee.nodeId !== nodeId)) {
      throw new CoordinatorError('remote_dispatch_unavailable', 422)
    }
    const owner = store.owner(chatId)
    if (!owner) throw new CoordinatorError('coordinator_not_found', 404)
    if (owner.kind === 'bot' && !store.bot(owner.botId).canDelegate)
      throw new CoordinatorError('delegation_disabled', 403)
    const project = owner.kind === 'project' ? store.get(nodeId, owner.logicalProjectId, true) : undefined
    const workspace = place.kind === 'workspace' ? workspaceFor(store, place.workspaceId) : undefined
    if (directory === 'new' && place.kind !== 'root') throw new CoordinatorError('invalid_place', 422)
    if (place.kind === 'root') {
      if (place.coordinatorChatId !== chatId || worktree === 'new') throw new CoordinatorError('invalid_root', 422)
      coordinatorRoot(owner)
    }
    const task = taskId != null ? assertConversationDispatch(store.storage, taskId) : undefined
    if (task) {
      if (!project || store.projectOfTask(nodeId, task)?.logicalProjectId !== project.logicalProjectId)
        throw new CoordinatorError('task_not_linked', 403)
      if (workspace?.projectId !== task.projectId) throw new CoordinatorError('invalid_place', 422)
    }
    // A card on the project brings its repository along.
    if (
      project &&
      workspace &&
      !task &&
      !project.links.some(
        ({ target }) => target.kind === 'repository' && target.nodeId === nodeId && target.id === workspace.projectId,
      )
    ) {
      throw new CoordinatorError('repository_not_linked', 403)
    }
    // Agents do a project's work. Threads a bot already has keep going, but it gets no new ones.
    if (project && assignee.kind === 'bot') throw new CoordinatorError('bot_not_in_project', 403)
    if (assignee.kind === 'provider') return { owner, workspace, task, config: assignee }
    const bot = store.bot(assignee.botId)
    return {
      owner,
      workspace,
      task,
      bot,
      config: {
        providerId: bot.provider,
        model: bot.model || 'default',
        effort: bot.thinkingLevel || undefined,
      },
    }
  }

  prepare(chatId: number, input: DispatchInput, description: string): PreparedDispatch {
    const { config } = this.resolve(chatId, input)
    if (!getProviders().some((p) => p.id === config.providerId && p.available))
      throw new CoordinatorError('provider_unavailable', 422)
    return { input, config: { providerId: config.providerId, model: config.model, effort: config.effort }, description }
  }

  async prepareAll(chatId: number, input: DispatchInput, description: string): Promise<PreparedDispatch> {
    if (input.place.nodeId === this.nodeId) return this.prepare(chatId, input, description)
    if (input.place.kind !== 'workspace' || !DELEGATION_NODE_ID.test(input.place.nodeId))
      throw new CoordinatorError('invalid_place', 422)
    const project = peerProject(this.store, this.nodeId, chatId)
    if (!project.links.some((l) => l.target.kind === 'repository' && l.target.nodeId === input.place.nodeId)) {
      throw new CoordinatorError('repository_not_linked', 403)
    }
    return preparePeer(
      this.store,
      this.nodeId,
      chatId,
      input,
      description,
      await fetchRemoteCatalog(input.place.nodeId),
    )
  }

  async startPrepared(chatId: number, operationId: string): Promise<DispatchReceipt> {
    const row = this.store.takeDispatch(this.nodeId, chatId, operationId)
    if (!row) return { state: 'failed', operationId, code: 'already_claimed' }
    return this.execute(chatId, row)
  }

  async dispatch(chatId: number, input: DispatchInput, description?: string): Promise<DispatchReceipt> {
    const { nodeId, store } = this
    const { operationId } = input
    const previous = store.operation(nodeId, chatId, operationId, input)
    if (previous) return previous
    const prepared = await this.prepareAll(chatId, input, threadTitle(input.prompt, description))
    const concurrent = store.operation(nodeId, chatId, operationId, input)
    if (concurrent) return concurrent
    store.claim(nodeId, chatId, input)
    return this.execute(chatId, prepared)
  }

  async acceptPeer(source: string, row: PeerDispatch) {
    const { input, parent } = row
    if (input.place.nodeId !== this.nodeId || source === this.nodeId) throw new CoordinatorError('invalid_machine', 403)
    const previous = this.store.operation(source, parent, input.operationId, input)
    if (previous) return previous
    this.store.claim(source, parent, input)
    return this.execute(parent, row, source)
  }

  private async forward(chatId: number, row: PreparedDispatch) {
    const { store, nodeId } = this
    const { input, config } = row
    const { operationId, place } = input
    let sent = false
    try {
      const checked = preparePeer(store, nodeId, chatId, input, row.description, await fetchRemoteCatalog(place.nodeId))
      if (
        config.providerId !== checked.config.providerId ||
        config.model !== checked.config.model ||
        config.effort !== checked.config.effort ||
        ('repositoryId' in row && row.repositoryId !== checked.repositoryId)
      ) {
        throw new CoordinatorError('assignee_changed')
      }
      const { logicalProjectId } = peerProject(store, nodeId, chatId)
      const rules = readRules(coordinatorDirectory({ kind: 'project', logicalProjectId }))
      sent = true
      const result = await callPeer<DispatchReceipt>(place.nodeId, 'dispatch', {
        ...checked,
        instructions: rules || undefined,
      })
      savePeerReceipt(store, nodeId, chatId, place.nodeId, operationId, result)
    } catch (error) {
      const refused = rejection(error)
      store.receipt(
        nodeId,
        sent && (!refused || error instanceof CoordinatorError)
          ? { state: 'uncertain', operationId }
          : { state: 'failed', operationId, code: refused?.code ?? 'dispatch_failed' },
      )
    }
    return store.operation(nodeId, chatId, operationId, input)!
  }

  private async discardWorktree(operationId: string, ws: Workspace, base: string) {
    const kept = await discardUnusedWorktree(this.store, ws, base).catch(
      (error: unknown) => 'cleanup_failed: ' + (error instanceof Error ? error.message : String(error)),
    )
    if (kept) {
      console.warn('[coordinator] kept the worktree of a failed dispatch', {
        operationId,
        workspaceId: ws.id,
        path: ws.worktreePath,
        reason: kept,
      })
    }
  }

  private async execute(chatId: number, row: PreparedDispatch, source?: string): Promise<DispatchReceipt> {
    const { input, description, config } = row
    const { nodeId, store } = this
    if (!source && input.place.nodeId !== nodeId) return this.forward(chatId, row)
    const peer = source ? (row as PeerDispatch) : undefined
    const resolve = () => {
      if (!peer) return this.resolve(chatId, input)
      const { place, assignee } = input
      if (
        input.directory === 'new' ||
        place.kind !== 'workspace' ||
        place.nodeId !== nodeId ||
        (assignee.kind === 'bot' && assignee.nodeId !== nodeId)
      ) {
        throw new CoordinatorError('invalid_place', 422)
      }
      const workspace = workspaceFor(store, place.workspaceId)
      if (workspace.projectId !== peer.repositoryId) throw new CoordinatorError('repository_changed')
      const bot = assignee.kind === 'bot' ? store.bot(assignee.botId) : undefined
      if (!bot && assignee.kind !== 'provider') throw new CoordinatorError('bot_unavailable', 422)
      return {
        owner: { kind: 'project' as const, logicalProjectId: peer.logicalProjectId },
        workspace,
        bot,
        task: undefined,
        config:
          assignee.kind === 'provider'
            ? assignee
            : {
                providerId: bot!.provider,
                model: bot!.model || 'default',
                effort: bot!.thinkingLevel || undefined,
              },
      }
    }
    const { operationId } = input
    const { providerId } = config
    let chat: { nodeId: string; chatId: number } | undefined
    let created: { ws: Workspace; base: string } | undefined
    try {
      if (input.taskId != null) await waitForTaskTitle(input.taskId)
      const { workspace, task } = resolve()
      if (!getProviders().some((p) => p.id === providerId && p.available))
        throw new CoordinatorError('provider_unavailable', 422)
      const { modelId, effort, modeId } = await resolveAgentConfig(
        {
          ...config,
          modeId: input.assignee.kind === 'provider' ? input.assignee.modeId : undefined,
        },
        true,
      )
      let ws = workspace
      if (task) {
        const made = await taskWorkspace(store.storage, task, input.worktree, {
          workspaceId: workspace?.id,
          originChatId: chatId,
        })
        ws = made.workspace
        if (made.base) created = { ws, base: made.base }
      } else if (input.worktree === 'new') {
        // A checkout can change outside Operon or be detached. Never use a
        // stale display branch, or silently fall back to the default branch.
        if (!workspace) throw new CoordinatorError('worktree_workspace_required', 422)
        const base = await getHeadSha(workspace.worktreePath)
        if (!base) throw new CoordinatorError('worktree_base_unavailable', 422)
        ws = await provisionWorkspace(store.storage, {
          projectId: workspace.projectId,
          name: 'thread-' + operationId,
          originChatId: source ? undefined : chatId,
          base,
        })
        created = { ws, base }
      }
      const child = store.write(() => {
        const current = resolve()
        if (
          current.config.providerId !== providerId ||
          current.config.model !== config.model ||
          current.config.effort !== config.effort
        )
          throw new CoordinatorError('assignee_changed')
        const { owner, bot } = current
        const trigger = !source && store.triggerRun(operationId)
        if (trigger && (trigger.state !== 'starting' || !trigger.enabled || !trigger.current)) {
          throw new CoordinatorError('trigger_changed')
        }
        const allocated = allocateExternalChat(store.storage, {
          workspaceId: ws?.id,
          providerId,
          modelId,
          effort,
          // A Bot has its own setting, and what an outside event starts is not work the user handed off.
          modeId: bot ? bot.permissionMode || undefined : trigger ? undefined : modeId,
          binding: {
            parentChatId: source ? 0 : chatId,
            remoteParent: source ? { nodeId: source, chatId } : undefined,
            ...(input.directory === 'new' && { separateDirectory: true }),
            ...(trigger && { trigger: true }),
            projectRules: peer?.instructions,
            description: threadTitle(input.prompt, description),
            model: config.model,
            operationId,
            botId: bot?.id,
            rootCoordinatorChatId: ws ? undefined : chatId,
          },
        })
        if (task && ws) {
          bindTaskConversation(store.storage, task, {
            chatId: allocated.chatId,
            workspace: ws,
            mode: input.worktree,
            providerId,
            model: modelId,
            effort,
          })
        }
        if (trigger) store.attachTriggerChat(operationId, allocated.chatId)
        if (source && peer) {
          mirrorLink(
            store,
            nodeId,
            source,
            { parent: chatId, logicalProjectId: peer.logicalProjectId, linkId: operationId, chatId: allocated.chatId },
            'dispatched',
          )
        } else if (owner.kind === 'project') {
          store.link(
            nodeId,
            owner.logicalProjectId,
            { nodeId, kind: 'chat', id: allocated.chatId },
            randomUUID(),
            'dispatched',
          )
        }
        store.receipt(source ?? nodeId, { state: 'pending', operationId, chat: { nodeId, chatId: allocated.chatId } })
        return { ...allocated, owner }
      })
      if (!source && child.owner.kind === 'project')
        store.publish({ type: 'links-changed', logicalProjectId: child.owner.logicalProjectId })
      if (!source) store.publish({ type: 'work-changed', coordinatorChatId: chatId })
      if (task) broadcastTask(store.storage, task.id)
      chat = { nodeId, chatId: child.chatId }
      const started = await startExternalChat(
        source ? { nodeId: source, chatId } : chatId,
        child.chatId,
        child.agentId,
        task && ws
          ? taskConversationPrompt(store.storage, task, {
              workspace: ws,
              mode: input.worktree,
              note: input.prompt,
              thread: child.owner.kind === 'project',
            })
          : input.prompt,
        task && taskConversationFiles(store.storage, task),
      )
      const receipt: DispatchReceipt = {
        state: 'accepted',
        operationId,
        chat,
        requestId: started.turn_id,
        workspaceId: ws?.id,
      }
      store.receipt(source ?? nodeId, receipt)
      return receipt
    } catch (error) {
      // Delivery may have reached a provider. Keep the original chat, never auto-retry it.
      const receipt: DispatchReceipt = chat
        ? { state: 'uncertain', operationId, chat }
        : { state: 'failed', operationId, code: error instanceof CoordinatorError ? error.code : 'dispatch_failed' }
      store.receipt(source ?? nodeId, receipt)
      // Only a worktree no chat ever received is ours to undo. Once a chat has
      // it, the outcome is uncertain and the chat owns it.
      if (created && !chat) await this.discardWorktree(operationId, created.ws, created.base)
      return receipt
    }
  }
}
