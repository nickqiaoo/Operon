import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import type {
  DispatchConfirmInput,
  DispatchProvider,
  ResourceRef,
  ProjectLink,
  DispatchInput,
  DispatchReceipt,
  WorkActionReceipt,
} from '@shared/coordinators'
import { DELEGATION_NODE_ID } from '@shared/delegations'
import { providerForAgentType } from '@shared/external-agent'
import { dispatchMode } from '@shared/permission-modes'
import { CoordinatorError, type CoordinatorStore, type PreparedDispatch } from '../../storage/coordinators.js'
import { DelegationHttpError, delegationRequest } from '../delegation-transport.js'
import type { DelegationHost } from '../delegation-host.js'
import type { AgentModelCatalogEntry } from '../agents/model-catalog.js'
import { peekProviderModels } from '../ai/provider-models-cache.js'

export interface RemoteCatalog {
  label: string
  providers: DispatchProvider[]
  bots: (DispatchConfirmInput['bots'][number] & { effort?: string })[]
  workspaces: { id: number; projectId: number; project: string; name: string }[]
}

/** What a dispatch form offers of an agent on this machine. Undefined when its list can't be read. */
export function dispatchProvider(entry: AgentModelCatalogEntry, name: string): DispatchProvider | undefined {
  if (entry.error || entry.pending) return
  const providerId = providerForAgentType(entry.agentType)
  const catalog = peekProviderModels(providerId)
  const noAuto = new Set(
    catalog?.configOptions
      .find((o) => o.category === 'model')
      ?.options.filter((o) => o.supportsAutoMode === false)
      .map((o) => o.value),
  )
  const models: DispatchProvider['models'] = (entry.models ?? []).map((m) =>
    noAuto.has(m.id) ? { ...m, supportsAutoMode: false } : m,
  )
  if (entry.currentModel && !models.some((m) => m.id === entry.currentModel)) models.unshift({ id: entry.currentModel })
  if (!models.some((m) => m.id === 'default')) models.push({ id: 'default', name: 'Provider default' })
  return {
    providerId,
    name,
    models,
    efforts: entry.efforts,
    modes: (catalog?.modes ?? []).map(({ id, name }) => ({ id, name })),
  }
}

export async function localCatalog(store: CoordinatorStore, host: DelegationHost): Promise<RemoteCatalog> {
  const { agents } = await host.catalog(undefined, undefined, 'full')
  const { storage } = store
  return {
    label: hostname(),
    providers: agents.flatMap((entry) => dispatchProvider(entry, entry.agentType) ?? []),
    bots: storage
      .listAgents()
      .filter((bot) => !bot.hidden)
      .map((bot) => ({
        botId: bot.id,
        name: bot.name,
        avatarId: bot.avatarId,
        providerId: bot.provider,
        model: bot.model || 'default',
        effort: bot.thinkingLevel || undefined,
      })),
    workspaces: storage
      .listProjects()
      .flatMap((project) =>
        storage
          .listWorkspaces(project.id)
          .map((ws) => ({ id: ws.id, name: ws.name, projectId: project.id, project: project.name })),
      ),
  }
}

export function callPeer<T>(node: string, path: string, body?: unknown, options?: { signal?: AbortSignal }) {
  if (!DELEGATION_NODE_ID.test(node)) throw new CoordinatorError('invalid_machine', 422)
  return delegationRequest<T>(node, '/api/delegations/coordinator/' + path, body, options)
}

export function rejection(error: unknown) {
  if (error instanceof DelegationHttpError && [400, 403, 404, 409, 422].includes(error.status)) {
    return new CoordinatorError(error.code || 'remote_rejected', error.status as 400 | 403 | 404 | 409 | 422)
  }
  if (error instanceof CoordinatorError) return error
}

export async function fetchRemoteCatalog(nodeId: string): Promise<RemoteCatalog> {
  try {
    const catalog = await callPeer<RemoteCatalog & { coordinatorOperationsV1: boolean }>(nodeId, 'catalog')
    if (!catalog.coordinatorOperationsV1) throw new CoordinatorError('peer_upgrade_required', 422)
    return catalog
  } catch (error) {
    throw rejection(error) ?? new CoordinatorError('machine_offline', 503)
  }
}

export function validateRemoteRef(target: ResourceRef, catalog: RemoteCatalog) {
  if (target.kind === 'repository' && catalog.workspaces.some((w) => w.projectId === target.id)) return
  if (target.kind === 'bot' && catalog.bots.some((bot) => bot.botId === target.id)) return
  throw new CoordinatorError('target_unavailable', 422)
}

export interface ProjectSource {
  logicalProjectId: string
  parent: number
}
/** `instructions` carries the project's rules.md. The name is kept because older versions reject unknown fields. */
export type PeerDispatch = PreparedDispatch & ProjectSource & { repositoryId: number; instructions?: string }
export interface ChatLink extends ProjectSource {
  linkId: string
  chatId: number
}

export function peerProject(store: CoordinatorStore, node: string, parent: number, active = true) {
  const owner = store.owner(parent)
  if (owner?.kind !== 'project') throw new CoordinatorError('project_required', 403)
  return store.get(node, owner.logicalProjectId, active)
}

export function modeAvailable(provider: DispatchProvider, model: string, modeId: string) {
  return (
    dispatchMode(provider.providerId, provider.modes ?? [], {
      wanted: modeId,
      supportsAutoMode: provider.models.find((m) => m.id === model)?.supportsAutoMode,
    }) === modeId
  )
}

export function preparePeer(
  store: CoordinatorStore,
  node: string,
  parent: number,
  input: DispatchInput,
  description: string,
  catalog: RemoteCatalog,
): PeerDispatch {
  const { place, assignee } = input
  if (place.kind !== 'workspace' || place.nodeId === node) throw new CoordinatorError('invalid_place', 422)
  const ws = catalog.workspaces.find((w) => w.id === place.workspaceId)
  const project = peerProject(store, node, parent)
  if (
    !ws ||
    !project.links.some(
      ({ target }) => target.nodeId === place.nodeId && target.kind === 'repository' && target.id === ws.projectId,
    )
  )
    throw new CoordinatorError('repository_not_linked', 403)
  if (assignee.kind === 'bot') throw new CoordinatorError('bot_not_in_project', 403)
  // A card is known only to the machine that has it.
  if (input.taskId != null) throw new CoordinatorError('invalid_place', 422)
  const { providerId, model, effort, modeId } = assignee
  const provider = catalog.providers.find((p) => p.providerId === providerId)
  if (!provider || !provider.models.some((m) => m.id === model)) throw new CoordinatorError('provider_unavailable', 422)
  const levels = provider.models.find((m) => m.id === model)?.efforts ?? provider.efforts
  if (effort && levels && !levels.includes(effort)) throw new CoordinatorError('invalid_effort', 422)
  if (modeId) {
    // An older version would refuse the field, or worse, not know it was asked for.
    if (!provider.modes) throw new CoordinatorError('peer_upgrade_required', 422)
    if (!modeAvailable(provider, model, modeId)) throw new CoordinatorError('invalid_mode', 422)
  }
  return {
    input,
    parent,
    logicalProjectId: project.logicalProjectId,
    repositoryId: ws.projectId,
    description,
    config: { providerId, model, effort },
  }
}

export function mirrorLink(
  store: CoordinatorStore,
  node: string,
  source: string,
  data: ChatLink,
  origin: ProjectLink['origin'],
) {
  const { logicalProjectId, parent, linkId, chatId } = data
  const db = store.db
  if (
    db
      .prepare('SELECT 1 FROM coordinator_operations WHERE source_node_id=? AND invocation_key=?')
      .get(source, 'revoke/' + linkId)
  )
    throw new CoordinatorError('link_revoked')
  if (
    db
      .prepare(
        `SELECT 1 FROM logical_project_links WHERE project_node_id=? AND logical_project_id=?
    AND coordinator_chat_id=? AND link_id=? AND target_node_id=? AND target_id=? AND chat_origin=?`,
      )
      .get(source, logicalProjectId, parent, linkId, node, chatId, origin)
  )
    return
  if (db.prepare('SELECT 1 FROM logical_project_links WHERE link_id=?').get(linkId))
    throw new CoordinatorError('link_conflict')
  if (origin === 'manual') store.independentChat(node, chatId)
  db.prepare(
    `INSERT INTO logical_project_links(project_node_id,logical_project_id,target_node_id,target_kind,
    target_id,link_id,chat_origin,coordinator_chat_id,created_at) VALUES (?,?,?,'chat',?,?,?,?,?)`,
  ).run(source, logicalProjectId, node, chatId, linkId, origin, parent, Date.now())
}

export function revokeMirror(
  store: CoordinatorStore,
  node: string,
  source: string,
  data: Omit<ChatLink, 'logicalProjectId'>,
) {
  const { linkId, parent, chatId } = data
  const key = 'revoke/' + linkId
  store.write(() => {
    const now = Date.now()
    store.db
      .prepare(
        `DELETE FROM logical_project_links WHERE link_id=? AND project_node_id=? AND coordinator_chat_id=?
      AND target_node_id=? AND target_id=? AND chat_origin='manual'`,
      )
      .run(linkId, source, parent, node, chatId)
    store.db
      .prepare(
        `INSERT OR IGNORE INTO coordinator_operations (source_node_id,operation_id,kind,payload_hash,coordinator_node_id,
      coordinator_chat_id,target_node_id,target_chat_id,invocation_key,state,created_at,updated_at)
      VALUES (?,?,'revoke',?,?,?,?,?,?,'done',?,?)`,
      )
      .run(source, randomUUID(), key, source, parent, node, chatId, key, now, now)
  })
}

export function mirrorFor(
  store: CoordinatorStore,
  node: string,
  source: string,
  parent: number,
  linkId: string,
  id: number,
): ProjectLink {
  const row = store.db
    .prepare(
      `SELECT chat_origin origin FROM logical_project_links WHERE project_node_id=? AND
    coordinator_chat_id=? AND link_id=? AND target_node_id=? AND target_id=? AND target_kind='chat'`,
    )
    .get(source, parent, linkId, node, id) as Pick<ProjectLink, 'origin'> | undefined
  if (!row) throw new CoordinatorError('invalid_link', 403)
  return { origin: row.origin, target: { kind: 'chat', nodeId: node, id }, linkId }
}

type PendingLink = ChatLink & { target: string }
export async function attach(
  store: CoordinatorStore,
  node: string,
  logicalProjectId: string,
  target: ResourceRef,
  linkId: string,
) {
  const project = store.get(node, logicalProjectId, true)
  if (target.kind === 'bot') throw new CoordinatorError('bot_not_in_project', 422)
  if (target.nodeId === node) return store.write(() => store.link(node, logicalProjectId, target, linkId))
  if (target.kind !== 'chat') {
    validateRemoteRef(target, await fetchRemoteCatalog(target.nodeId))
    return store.write(() => store.link(node, logicalProjectId, target, linkId, 'manual', true))
  }
  if (!DELEGATION_NODE_ID.test(target.nodeId)) throw new CoordinatorError('invalid_machine', 422)
  const existing = project.links.find(
    (l) => l.target.kind === 'chat' && l.target.id === target.id && l.target.nodeId === target.nodeId,
  )
  if (existing) return existing
  const parent = project.coordinatorRef.chatId
  const { db } = store
  db.prepare(`INSERT OR IGNORE INTO coordinator_link_ops VALUES(?,?,?,?,?,?,'pending')`).run(
    node,
    linkId,
    logicalProjectId,
    parent,
    target.nodeId,
    target.id,
  )
  const op = db
    .prepare(
      `SELECT link_id id FROM coordinator_link_ops WHERE source_node_id=? AND logical_project_id=?
    AND target_node_id=? AND target_chat_id=?`,
    )
    .get(node, logicalProjectId, target.nodeId, target.id) as { id: string } | undefined
  if (!op) throw new CoordinatorError('link_conflict')
  return finishLink(store, node, { logicalProjectId, parent, target: target.nodeId, linkId: op.id, chatId: target.id })
}

async function finishLink(store: CoordinatorStore, node: string, { target, ...data }: PendingLink) {
  const { logicalProjectId, linkId, chatId } = data
  const clear = () =>
    store.db.prepare('DELETE FROM coordinator_link_ops WHERE source_node_id=? AND link_id=?').run(node, linkId)
  try {
    const result = await callPeer<{ ok: boolean }>(target, 'link', data)
    if (!result.ok) throw new Error('No acknowledgment')
  } catch (error) {
    const refused = rejection(error)
    if (refused) clear()
    throw refused ?? new CoordinatorError('machine_offline', 503)
  }
  const link = store.write(() => {
    const saved = store.link(
      node,
      logicalProjectId,
      { kind: 'chat', nodeId: target, id: chatId },
      linkId,
      'manual',
      true,
    )
    clear()
    return saved
  })
  store.publish({ type: 'links-changed', logicalProjectId })
  return link
}

export type PeerReceipt = DispatchReceipt | WorkActionReceipt

// Compare both the peer and operation against the durable claim. A delayed HTTP
// response must never downgrade a receipt already recovered by reconciliation.
export function savePeerReceipt(
  store: CoordinatorStore,
  node: string,
  parent: number,
  target: string,
  operationId: string,
  result: PeerReceipt,
) {
  const row = store.db
    .prepare(
      `SELECT kind,target_chat_id child FROM coordinator_operations WHERE source_node_id=?
    AND coordinator_chat_id=? AND target_node_id=? AND operation_id=? AND state IN ('claimed','pending','uncertain')`,
    )
    .get(node, parent, target, operationId) as { kind: string; child: number | null } | undefined
  if (!row) return
  const { chat } = result
  if (
    result.operationId !== operationId ||
    (chat && (chat.nodeId !== target || !Number.isSafeInteger(chat.chatId) || chat.chatId <= 0)) ||
    (row.child && chat?.chatId !== row.child) ||
    (result.state === 'accepted' && !chat) ||
    !['accepted', 'pending', 'uncertain', 'failed'].includes(result.state)
  )
    throw new CoordinatorError('invalid_receipt')
  if (row.kind !== 'dispatch') {
    if (!chat || (row.kind !== 'send' && row.kind !== 'stop')) throw new CoordinatorError('invalid_receipt')
    store.actionReceipt(node, { ...result, chat })
    return
  }
  if ((result.state === 'accepted' && !result.requestId) || (result.state === 'failed' && !result.code)) {
    throw new CoordinatorError('invalid_receipt')
  }
  const { logicalProjectId } = peerProject(store, node, parent, false)
  store.write(() => {
    if (chat)
      store.link(
        node,
        logicalProjectId,
        { nodeId: target, kind: 'chat', id: chat.chatId },
        operationId,
        'dispatched',
        true,
      )
    store.receipt(node, result as DispatchReceipt)
  })
  if (chat) store.publish({ type: 'links-changed', logicalProjectId })
}

interface RemoteOp {
  parent: number
  target: string
  operationId: string
  kind: string
  linkId?: string
  chatId: number
}
const inFlight = new WeakMap<CoordinatorStore, Map<string, Promise<void>>>()

export function reconcile(store: CoordinatorStore, node: string, parent?: number, operation?: string) {
  const active = inFlight.get(store) ?? new Map<string, Promise<void>>()
  inFlight.set(store, active)
  const run = (key: string, fn: () => Promise<unknown>) => {
    const task = active.get(key)
    if (task) return task
    const started = fn()
      .then(
        () => {},
        () => {
          /* The pending row survives an unavailable machine. */
        },
      )
      .finally(() => active.delete(key))
    active.set(key, started)
    return started
  }
  const rows = store.db
    .prepare(
      `SELECT coordinator_chat_id parent,target_node_id target, operation_id operationId,kind,
    substr(invocation_key,8) linkId,target_chat_id chatId FROM coordinator_operations WHERE source_node_id=? AND target_node_id<>?
    AND kind IN ('dispatch','send','stop','revoke') AND state IN ('pending','uncertain')
    AND (? IS NULL OR coordinator_chat_id=?) AND (? IS NULL OR operation_id=?)`,
    )
    .all(node, node, parent ?? null, parent ?? null, operation ?? null, operation ?? null) as RemoteOp[]
  const tasks = rows.map(({ operationId, parent, kind, target, linkId, chatId }) =>
    run(operationId, async () => {
      if (kind === 'revoke') {
        const response = await callPeer<{ ok: boolean }>(target, 'revoke', { parent, linkId, chatId })
        if (response.ok)
          store.db
            .prepare(
              "UPDATE coordinator_operations SET state='done',updated_at=? WHERE source_node_id=? AND operation_id=?",
            )
            .run(Date.now(), node, operationId)
      } else {
        const result = await callPeer<PeerReceipt>(target, 'operations/' + parent + '/' + operationId)
        savePeerReceipt(store, node, parent, target, operationId, result)
      }
    }),
  )
  if (!operation) {
    const links = store.db
      .prepare(
        `SELECT coordinator_chat_id parent,logical_project_id logicalProjectId,link_id linkId,
      target_node_id target,target_chat_id chatId FROM coordinator_link_ops WHERE source_node_id=? AND state='pending'
      AND (? IS NULL OR coordinator_chat_id=?)`,
      )
      .all(node, parent ?? null, parent ?? null) as PendingLink[]
    for (const link of links) tasks.push(run('link/' + link.linkId, () => finishLink(store, node, link)))
  }
  return Promise.all(tasks)
}

export function monitorRemoteOperations(store: CoordinatorStore, node: string) {
  const tick = () => {
    void reconcile(store, node)
  }
  tick()
  const timer = setInterval(tick, 30_000)
  timer.unref()
  return () => clearInterval(timer)
}
