import { listTriggers, changeTrigger, listRuns } from '../services/coordinator/triggers.js'
import { memoryFile } from '../services/coordinator/project-memory.js'
import { pullAction, threadDelivery } from '../services/coordinator/delivery.js'
import { getTurnFileDiffs } from '../services/ai/rewind.js'
import { CheckpointStore } from '../services/rewind/index.js'
import { join } from 'node:path'
import { lstat } from 'node:fs/promises'
import { listOutputFiles } from '../services/assistant/workspace-files.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { DELEGATION_PROVIDER_ID } from '@shared/delegations'
import { CoordinatorError, type CoordinatorStore } from '../storage/coordinators.js'
import { selfNodeId } from '../services/local-identity.js'
import { attach, fetchRemoteCatalog, reconcile, validateRemoteRef } from '../services/coordinator/remote.js'
import { assertIdle, CoordinatorService } from '../services/coordinator/service.js'
import { listBotSchedules, changeBotSchedule } from '../services/coordinator/schedules.js'
import { getHeartbeat, setHeartbeat } from '../services/coordinator/heartbeat.js'
import {
  memoryFiles,
  readBotProfile,
  readMemory,
  saveMemory,
  upgradeMemoryLayout,
} from '../services/coordinator/memory.js'
import { isPrivateWorker } from '../services/coordinator/role.js'
import { childDirectory, coordinatorDirectory, coordinatorRoot, workspaceFor } from '../services/coordinator/runtime.js'

const id = z.number().int().positive().safe()
const chatId = z.coerce.number().int().positive().safe()
const uuid = z.string().uuid()
const name = z.string().trim().min(1).max(250)
const provider = z.object({
  providerId: z.string().regex(DELEGATION_PROVIDER_ID),
  model: name,
  effort: name.optional(),
})
const target = z.object({ kind: z.enum(['repository', 'chat', 'task', 'bot']), id, nodeId: name })
const details = z.object({
  name,
  description: z.string().max(10000).optional(),
  instructions: z.string().max(100000).optional(),
})
const project = details.extend({ logicalProjectId: uuid })
const create = project
  .merge(provider)
  .extend({
    permissionMode: name.optional(),
    workspaceId: id.optional(),
    repositories: z.array(target).max(100).optional(),
  })
  .strict()
const fromChat = project.extend({ chatId: id }).strict()
const pullPolicy = z
  .object({ watch: z.boolean(), fixCI: z.boolean(), addressReviews: z.boolean(), reply: z.boolean() })
  .strict()
  .refine((p) => !p.reply || p.addressReviews)
const patch = details
  .partial()
  .extend({ version: id, pullPolicy: pullPolicy.optional(), archived: z.boolean().optional() })
  .strict()
const owner = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project'), logicalProjectId: uuid }),
  z.object({ kind: z.literal('bot'), botId: id }),
])
const action = z.object({
  operationId: uuid,
  target: z.object({ nodeId: name, chatId: id }).strict(),
  linkId: uuid.optional(),
})
export const workAction = z.discriminatedUnion('action', [
  action.extend({ action: z.literal('send'), text: z.string().trim().min(1).max(100000) }).strict(),
  action.extend({ action: z.literal('stop'), expectedTurnId: name }).strict(),
])
export const dispatch = z
  .object({
    directory: z.enum(['shared', 'new']).optional(),
    operationId: uuid,
    prompt: z.string().trim().min(1).max(100000),
    worktree: z.enum(['shared', 'new']),
    place: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('root'), nodeId: name, coordinatorChatId: id }).strict(),
      z.object({ kind: z.literal('workspace'), nodeId: name, workspaceId: id }).strict(),
    ]),
    assignee: z.discriminatedUnion('kind', [
      provider.extend({ kind: z.literal('provider'), modeId: name.optional() }).strict(),
      z.object({ kind: z.literal('bot'), botId: id, nodeId: name }).strict(),
    ]),
  })
  .strict()

export function coordinatorRoutes(store: CoordinatorStore) {
  const router = new Hono()
  const service = () => new CoordinatorService(store, selfNodeId())
  function changed(project: ReturnType<CoordinatorStore['get']>) {
    const { logicalProjectId, version } = project
    store.publish({ type: 'project-changed', logicalProjectId, version })
    return project
  }
  router.onError((error, c) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return c.json({ code: 'invalid_input', message: 'Invalid request.', retryable: false }, 400)
    }
    if (error instanceof CoordinatorError) {
      return c.json({ code: error.code, message: error.message, retryable: error.code === 'chat_busy' }, error.status)
    }
    throw error
  })

  router.get('/logical-projects', (c) =>
    c.json({
      items: store.list(
        selfNodeId(),
        c.req.query('archived') === undefined ? undefined : c.req.query('archived') === 'true',
      ),
    }),
  )
  router.get('/logical-projects/:id', (c) => c.json(store.get(selfNodeId(), uuid.parse(c.req.param('id')))))
  router.post('/logical-projects', async (c) => {
    const input = create.parse(await c.req.json())
    if (input.workspaceId) workspaceFor(store, input.workspaceId)
    coordinatorRoot({ kind: 'project', logicalProjectId: input.logicalProjectId })
    const remote = input.repositories?.filter((ref) => ref.nodeId !== 'local' && ref.nodeId !== selfNodeId()) ?? []
    await Promise.all(
      [...new Set(remote.map((ref) => ref.nodeId))].map(async (node) => {
        const catalog = await fetchRemoteCatalog(node)
        for (const ref of remote) if (ref.nodeId === node) validateRemoteRef(ref, catalog)
      }),
    )
    return c.json(changed(store.create(selfNodeId(), input, true)), 201)
  })
  router.post('/logical-projects/from-chat', async (c) => {
    const input = fromChat.parse(await c.req.json())
    assertIdle(input.chatId)
    coordinatorRoot({ kind: 'project', logicalProjectId: input.logicalProjectId })
    return c.json(changed(store.create(selfNodeId(), input)), 201)
  })
  router.patch('/logical-projects/:id', async (c) => {
    const projectId = uuid.parse(c.req.param('id'))
    const input = patch.parse(await c.req.json())
    const nodeId = selfNodeId()
    const project = store.get(nodeId, projectId)
    if (input.version !== project.version) {
      return c.json(
        {
          code: 'version_conflict',
          message: 'This project has changed. Refresh and try again.',
          version: project.version,
          retryable: false,
        },
        409,
      )
    }
    // Only the change to archived needs idle chats. Editing an archived project does not.
    if (input.archived && !project.archived) {
      assertIdle(project.coordinatorRef.chatId)
      for (const link of project.links) {
        if (link.target.kind === 'chat' && link.target.nodeId === nodeId) assertIdle(link.target.id)
      }
    }
    return c.json(changed(store.update(nodeId, projectId, input)))
  })
  router.post('/logical-projects/:id/tasks', async (c) => {
    const input = z
      .object({
        operationId: uuid,
        repositoryId: id,
        title: name,
        description: z.string().trim().max(100000).optional(),
        sourceLinkId: uuid.optional(),
        parentTaskId: id.optional(),
      })
      .strict()
      .parse(await c.req.json())
    const result = service().createTask(uuid.parse(c.req.param('id')), input, 'human')
    return c.json(result, result.created ? 201 : 200)
  })
  router.post('/logical-projects/:id/links', async (c) => {
    const { target: ref, linkId } = z
      .object({ target, linkId: uuid })
      .strict()
      .parse(await c.req.json())
    const logicalProjectId = uuid.parse(c.req.param('id'))
    const result = await attach(store, selfNodeId(), logicalProjectId, ref, linkId)
    store.publish({ type: 'links-changed', logicalProjectId })
    return c.json(result)
  })
  router.delete('/logical-projects/:id/links/:linkId', (c) => {
    const logicalProjectId = uuid.parse(c.req.param('id'))
    const node = selfNodeId()
    const linkId = uuid.parse(c.req.param('linkId'))
    const project = store.get(node, logicalProjectId)
    const link = project.links.find((l) => l.linkId === linkId)
    store.write(() => store.unlink(node, logicalProjectId, linkId))
    store.publish({ type: 'links-changed', logicalProjectId })
    if (link?.target.kind === 'chat' && link.target.nodeId !== node) {
      void reconcile(store, node, project.coordinatorRef.chatId)
      return c.json({ pending: true }, 202)
    }
    return c.body(null, 204)
  })
  router.post('/coordinators/open', async (c) => {
    const { owner: target, locale } = z
      .object({
        owner,
        locale: z
          .string()
          .max(64)
          .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/)
          .optional(),
      })
      .parse(await c.req.json())
    const opened = await service().open(target)
    if (target.kind === 'bot' && locale) store.storage.set('bot:locale:' + target.botId, locale)
    return c.json({ ...opened, locale })
  })
  router.get('/coordinators/:id/owner', (c) => {
    const id = chatId.parse(c.req.param('id'))
    const main = store.owner(id)
    if (main) return c.json({ owner: main })
    const meta = store.storage.getChatMeta(id)
    const child = meta?.metadata?.externalAgent
    // Repository threads open in their own workspace, even if a Bot runs them.
    if (meta?.workspaceId != null) return c.json({ owner: null, workspaceId: meta.workspaceId })
    if (
      !meta ||
      !child?.operationId ||
      child.remoteParent ||
      child.trigger ||
      child.worker === 'webhook' ||
      child.rootCoordinatorChatId !== child.parentChatId
    ) {
      return c.json({ owner: null })
    }
    const parent = store.owner(child.parentChatId)
    if (!parent || (child.worker && !isPrivateWorker(meta, parent))) return c.json({ owner: null })
    return c.json({
      owner: parent,
      thread: {
        cwd: child.separateDirectory ? childDirectory(parent, id) : undefined,
        chatId: id,
        title: meta.title,
        providerId: meta.providerId,
      },
    })
  })
  router.get('/coordinators/:id/heartbeat', (c) => c.json(getHeartbeat(store, chatId.parse(c.req.param('id')))))
  router.post('/coordinators/:id/heartbeat', async (c) => {
    const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    const input = z
      .object({
        enabled: z.boolean(),
        prompt: z.string().max(4000),
        checklistRevision: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        quietHours: z.object({ enabled: z.boolean(), start: time, end: time }).strict().optional(),
        intervalMinutes: z.number().int().min(15).max(1440),
        revision: z.number().int().nonnegative().safe(),
      })
      .strict()
      .parse(await c.req.json())
    return c.json(setHeartbeat(store, chatId.parse(c.req.param('id')), input))
  })
  router.get('/coordinators/:id/outputs', async (c) => {
    const owner = store.owner(chatId.parse(c.req.param('id')))
    if (owner?.kind !== 'bot') throw new CoordinatorError('bot_unavailable', 404)
    store.bot(owner.botId)
    const dir = join(coordinatorRoot(owner), 'outputs')
    const stat = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw new CoordinatorError('workspace_unavailable', 422)
    })
    if (stat && !stat.isDirectory()) throw new CoordinatorError('workspace_unavailable', 422)
    return c.json({ dir, files: stat ? await listOutputFiles(dir) : [] })
  })
  router.get('/coordinators/:id/triggers', (c) => c.json(listTriggers(store, chatId.parse(c.req.param('id')))))
  router.post('/coordinators/:id/triggers', async (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(await changeTrigger(store, chatId.parse(c.req.param('id')), await c.req.json()))
  })
  router.get('/coordinators/:id/triggers/:triggerId/runs', (c) =>
    c.json(
      listRuns(
        store,
        chatId.parse(c.req.param('id')),
        uuid.parse(c.req.param('triggerId')),
        z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(c.req.query('offset') ?? 0),
      ),
    ),
  )
  router.get('/coordinators/:id/schedules', (c) =>
    c.json({ items: listBotSchedules(store, chatId.parse(c.req.param('id'))) }),
  )
  router.post('/coordinators/:id/schedules', async (c) => {
    const parent = chatId.parse(c.req.param('id'))
    await changeBotSchedule(store, parent, await c.req.json())
    return c.json({ items: listBotSchedules(store, parent) })
  })
  for (const file of ['memory', 'soul', 'rules'] as const) {
    function directory(id: number, write: boolean) {
      const owner = store.owner(id)
      if (!owner || (file === 'soul' && owner.kind !== 'bot') || (file === 'rules' && owner.kind !== 'project'))
        throw new CoordinatorError('coordinator_not_found', 404)
      if (owner.kind === 'bot') store.bot(owner.botId)
      else store.get(selfNodeId(), owner.logicalProjectId, write)
      return coordinatorDirectory(owner)
    }
    const path = '/coordinators/:id/' + file
    router.get(path, (c) => {
      const id = chatId.parse(c.req.param('id'))
      const bot = store.owner(id)?.kind === 'bot'
      const dir = directory(id, false)
      if (file === 'soul') return c.json(readBotProfile(dir, 'soul'))
      if (file === 'rules') return c.json(readMemory(dir, 'rules'))
      // memory.md is the index; `topic` names one of the memory files it lists.
      upgradeMemoryLayout(dir, bot ? 'bot' : 'project')
      const topic = c.req.query('topic')
      if (topic) return c.json(memoryFile(dir, topic))
      return c.json({ ...(bot ? readBotProfile(dir) : readMemory(dir)), topics: memoryFiles(dir) })
    })
    router.post(path, async (c) => {
      const input = z
        .object({
          text: z.string().max(16000),
          revision: z.string().regex(/^[a-f0-9]{64}$/),
          updatedAt: z.number().optional(),
          topics: z.array(z.string()).max(100).optional(),
        })
        .strict()
        .parse(await c.req.json())
      const id = chatId.parse(c.req.param('id'))
      const topic = c.req.query('topic')
      if (file === 'memory')
        upgradeMemoryLayout(directory(id, true), store.owner(id)?.kind === 'bot' ? 'bot' : 'project')
      if (topic && file === 'memory') {
        const saved = store.write(() =>
          memoryFile(directory(id, true), topic, { text: input.text, revision: input.revision }),
        )
        store.publish({ type: 'memory-changed', coordinatorChatId: id })
        return c.json(saved)
      }
      const saved = store.write(() =>
        saveMemory(directory(id, true), { text: input.text, revision: input.revision }, file),
      )
      store.publish({ type: file === 'soul' ? 'soul-changed' : 'memory-changed', coordinatorChatId: id })
      return c.json(saved)
    })
  }
  router.post('/project-threads/:id/:link/delivery', async (c) => {
    const thread = chatId.parse(c.req.param('id'))
    const linkId = uuid.parse(c.req.param('link'))
    const link = store.wakes.thread(selfNodeId(), thread)
    if (!link || link.linkId !== linkId) throw new CoordinatorError('invalid_link', 403)
    const parent = link.nodeId === selfNodeId() ? link.parent : undefined
    const url = z.string().max(512)
    const sha = z.string().regex(/^[0-9a-f]{40}$/)
    const input = z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('view'), url }),
        z.object({ action: z.literal('watch'), url, policy: pullPolicy.nullable() }),
        z.object({ action: z.literal('diff'), url, head: sha, base: sha }),
        z.object({
          action: z.literal('merge'),
          url,
          head: sha,
          base: sha,
          baseRefName: z.string().min(1).max(1024),
          method: z.enum(['merge', 'squash', 'rebase']),
        }),
        z.object({ action: z.literal('changes'), messageUid: name }),
      ])
      .parse(await c.req.json())
    if (input.action === 'changes') {
      const changes = threadDelivery(store, linkId, thread, false).changes
      const cp = CheckpointStore.get(thread, input.messageUid)
      const meta = store.storage.getChatMeta(thread)
      const ws = meta?.workspaceId
      if ((!ws && !parent) || !cp?.endSnapshotId || changes?.messageUid !== input.messageUid)
        throw new CoordinatorError('changes_unavailable', 404)
      const owner = { kind: 'project', logicalProjectId: link.projectId } as const
      const cwd = ws
        ? workspaceFor(store, ws).worktreePath
        : meta?.metadata?.externalAgent?.separateDirectory
          ? childDirectory(owner, thread)
          : coordinatorRoot(owner)
      const { files } = await getTurnFileDiffs(thread, cwd, input.messageUid)
      return c.json({ files, cwd: ws ? cwd : undefined })
    }
    if (parent && (input.action === 'merge' || input.action === 'watch')) store.get(selfNodeId(), link.projectId, true)
    return c.json(await pullAction(store, linkId, parent, input))
  })
  router.get('/coordinators/:id/channels', (c) => c.json({ items: store.botChannels(chatId.parse(c.req.param('id'))) }))
  router.get('/coordinators/:id/work', async (c) => c.json(await service().workAll(chatId.parse(c.req.param('id')))))
  router.post('/coordinators/:id/dispatch', async (c) => {
    const input = dispatch.parse(await c.req.json())
    const result = await service().dispatch(chatId.parse(c.req.param('id')), input)
    return c.json(result, result.state === 'accepted' ? 201 : result.state === 'failed' ? 422 : 202)
  })
  router.post('/coordinators/:id/actions', async (c) => {
    const input = workAction.parse(await c.req.json())
    const result = await service().act(chatId.parse(c.req.param('id')), input)
    return c.json(result, result.state === 'pending' || result.state === 'uncertain' ? 202 : 200)
  })
  router.get('/coordinators/:id/operations/:operationId', async (c) => {
    const parent = chatId.parse(c.req.param('id'))
    const operationId = uuid.parse(c.req.param('operationId'))
    await reconcile(store, selfNodeId(), parent, operationId)
    const result = store.operation(selfNodeId(), parent, operationId)
    if (!result) throw new CoordinatorError('operation_not_found', 404)
    return c.json(result)
  })
  return router
}
