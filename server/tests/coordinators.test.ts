import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import * as workspaceCreation from '../src/services/chat-workspace.js'
import * as workspaceProvision from '../src/services/workspace-provision.js'
import * as externalAgent from '../src/services/external-agent.js'
import type { Workspace } from '../src/types/project.js'
import { CoordinatorInbox } from '../src/services/coordinator/inbox.js'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { requestOperonElicitation } from '../src/services/ai/host-elicitation.js'
import { ChatBusyError, runChatTurn } from '../src/services/ai/chat-flow.js'
import { runBotSchedule } from '../src/services/coordinator/schedules.js'
import { botInstructions } from '../src/services/coordinator/bot-prompts.js'
import { sendToUser } from '../src/services/coordinator/bot-speech.js'
import { allocateExternalChat } from '../src/services/external-agent.js'
import { quietUntil } from '../src/services/quiet-hours.js'
import { WorkspaceChatService } from '../src/services/agent-comm/workspace-chat-service.js'
import { toShortId } from '../src/services/agent-comm/channel-message-format.js'
import { routeMessageToAgents, wakeUpChatForRecovery } from '../src/services/channel/agent-orchestrator.js'
import { buildAgentSystemPrompt } from '../src/services/channel/agent-system-prompt.js'
import { getHeartbeat, runDueHeartbeat } from '../src/services/coordinator/heartbeat.js'
import { coordinatorTool } from '../src/services/coordinator/tools.js'
import { CoordinatorService } from '../src/services/coordinator/service.js'
import { buildExternalAgentMcpServer } from '../src/routes/external-agent-mcp.js'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DispatchConfirmInput,
  DispatchReceipt,
  LogicalProject,
  OpenCoordinator,
  ProjectLink,
} from '@shared/coordinators'
import { makeTestApp, registerFakeScript, type TestApp } from './helpers/make-app.js'
import { createApp } from '../src/app.js'
import { SqliteStorage } from '../src/storage/sqlite.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'
import {
  beginChatTurn,
  emitChatTurnFinished,
  isChatTurnBusy,
  registerChatTurnAbort,
} from '../src/services/ai/chat-turn-lifecycle.js'
import {
  listPendingApprovals,
  observePendingInputPart,
  clearPendingApprovals,
} from '../src/services/ai/chat-pending-input.js'
import { clearExternalAgentNotifications } from '../src/services/external-agent-notifications.js'
import { abortChat } from '../src/services/ai/session-ops.js'
import { coordinatorInbox, coordinatorLifecycle } from '../src/services/coordinator/lifecycle.js'

vi.mock('../src/services/ai/rewind.js', async (original) => ({
  ...(await original<typeof import('../src/services/ai/rewind.js')>()),
  captureCheckpointIfNeeded: async () => undefined,
  captureTurnEndSnapshot: async () => {},
}))
vi.mock('../src/services/local-identity.js', async (original) => ({
  ...(await original<typeof import('../src/services/local-identity.js')>()),
  selfNodeId: () => 'studio',
}))

let app: TestApp
let home: string
const provider = { providerId: 'fake', model: 'fake-1' }
const project = () => ({
  logicalProjectId: randomUUID(),
  name: 'Release',
  instructions: 'Check the candidate.',
  ...provider,
})
const post = (path: string, input: object, method = 'POST') =>
  app.request('/api/' + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
async function create(input: object = project()): Promise<LogicalProject> {
  const response = await post('logical-projects', input)
  expect(response.status).toBe(201)
  return response.json()
}
async function say(chatId: number, text: string, workspaceId?: number) {
  const res = await post('ai/chat', {
    chatId,
    workspaceId,
    ...provider,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
  })
  const content = await res.text()
  expect(res.status, content).toBe(200)
  expect(content).toContain('ack')
}
async function manual(p: LogicalProject) {
  const { nodeId, chatId: parent } = p.coordinatorRef
  const chatId = app.storage.createChat({
    tp: 'chat',
    title: 'Manual',
    ...provider,
    workspaceId: app.workspaceId,
    updatedAt: Date.now(),
  })
  const links = 'logical-projects/' + p.logicalProjectId + '/links'
  const link = { linkId: randomUUID(), target: { kind: 'chat', id: chatId, nodeId } }
  expect((await post(links, link)).status).toBe(200)
  const actions = 'coordinators/' + parent + '/actions'
  const target = { nodeId, chatId }
  const send = { operationId: randomUUID(), target, linkId: link.linkId, action: 'send' as const, text: 'check once' }
  const unlink = () => app.request('/api/' + links + '/' + link.linkId, { method: 'DELETE' })
  return { parent, chatId, target, links, link, actions, send, unlink }
}

async function finishCheck(
  findings: { text: string; urgent: boolean }[] = [],
  unchecked: { check: string; reason: string }[] = [],
) {
  const worker = app.storage
    .listChatEntries({ tp: 'subagent' })
    .find((m) => m.metadata?.externalAgent?.worker === 'heartbeat' && isChatTurnBusy(m.id))
  if (!worker) throw new Error('Missing worker')
  const [host, peer] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'heartbeat', version: '1' })
  await buildExternalAgentMcpServer(['fake'], worker.id, app.storage, true).connect(host)
  await client.connect(peer)
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['heartbeat_finish'])
    const call = { name: 'heartbeat_finish', arguments: { findings, unchecked } }
    expect((await client.callTool(call)).isError).not.toBe(true)
    expect((await client.callTool(call)).isError).toBe(true)
  } finally {
    await client.close()
  }
}

function registerCoordinator(botChatId?: number) {
  registerFakeScript('coordinator', async function* ({ session }) {
    if (session.userMessage.includes('Last completed check:')) await finishCheck([{ text: 'ack', urgent: false }])
    yield { type: 'start' }
    if (botChatId && session.userMessage.startsWith('Background outcomes.')) sendToUser(botChatId, { text: 'ack' })
    yield { type: 'text-start', id: 'text' }
    yield { type: 'text-delta', id: 'text', text: 'ack' }
    yield { type: 'text-end', id: 'text' }
    yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  })
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'coordinator-'))
  vi.stubEnv('OPERON_HOME', home)
  app = await makeTestApp()
  registerCoordinator()
})
afterEach(async () => {
  clearExternalAgentNotifications()
  await shutdown()
  app?.cleanup()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('local project and bot coordinators', () => {
  it('creates a linked todo once, preserves the source and never takes ownership of its chat', async () => {
    const repositoryId = app.storage.getWorkspace(app.workspaceId)!.projectId
    const p = await create({ ...project(), repositories: [{ kind: 'repository', nodeId: 'studio', id: repositoryId }] })
    const { parent, chatId, link, unlink } = await manual(p)
    const path = 'logical-projects/' + p.logicalProjectId + '/tasks'
    const input = { operationId: randomUUID(), sourceLinkId: link.linkId, repositoryId, title: 'Release checklist' }
    expect((await post(path, { ...input, repositoryId: 999 })).status).toBe(403)
    expect((await post(path, { ...input, sourceLinkId: randomUUID() })).status).toBe(403)
    expect((await post(path, { ...input, sourceChatId: parent })).status).toBe(400)
    const responses = await Promise.all([post(path, input), post(path, input)])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201])
    const { taskId } = await responses[0].json()
    expect(await responses[1].json()).toMatchObject({ taskId })
    expect((await post(path, { ...input, title: 'Other' })).status).toBe(409)
    expect(app.storage.taskGet(taskId)).toMatchObject({
      status: 'todo',
      sourceChatId: chatId,
      executionChatId: null,
      assignedAgentId: null,
    })
    expect(await (await app.request('/api/tasks/' + taskId)).json()).toMatchObject({
      task: { sourceChat: { chatId, workspaceId: app.workspaceId } },
    })
    const service = new CoordinatorService(app.storage.coordinators, 'studio')
    const work = service.work(parent)
    expect(work.items.map((i) => i.chat.chatId)).toEqual([chatId])
    expect(work.tasks).toMatchObject([{ id: taskId, status: 'todo' }])
    await unlink()
    expect((await post(path, { ...input, operationId: randomUUID() })).status).toBe(403)
    expect(service.work(parent).items).toEqual([])
    await app.request('/api/logical-projects/' + p.logicalProjectId + '/links/' + work.tasks![0].linkId, {
      method: 'DELETE',
    })
    expect((await post(path, input)).status).toBe(200)
    expect(service.work(parent).tasks).toEqual([])
    expect(app.storage.taskGet(taskId)?.sourceChatId).toBe(chatId)
    const linkTask = { linkId: randomUUID(), target: { nodeId: 'studio', kind: 'task', id: taskId } }
    expect((await post('logical-projects/' + p.logicalProjectId + '/links', linkTask)).status).toBe(200)
    expect(service.work(parent).tasks?.[0].id).toBe(taskId)
  })

  it('scopes coordinator board tools to linked repositories and rejects an archived project', async () => {
    const repositoryId = app.storage.getWorkspace(app.workspaceId)!.projectId
    const p = await create({ ...project(), repositories: [{ kind: 'repository', nodeId: 'studio', id: repositoryId }] })
    const tool = (name: string, input: object) =>
      coordinatorTool(app.storage.coordinators, p.coordinatorRef.chatId, name, { ...input }, [])
    const input = { operationId: randomUUID(), title: 'Check version', repositoryId }
    await expect(tool('project_task_create', input)).resolves.toMatchObject({ created: true })
    await expect(tool('project_task_list', {})).resolves.toMatchObject({
      repositories: [{ repositoryId }],
      tasks: [{ title: input.title }],
    })
    await post('logical-projects/' + p.logicalProjectId, { version: 1, archived: true }, 'PATCH')
    await expect(tool('project_task_create', { ...input, operationId: randomUUID() })).rejects.toThrow(
      'project archived',
    )
  })

  it('keeps the provider session when the main chat only changes model or effort', async () => {
    const inputs: string[] = []
    registerFakeScript('coordinator', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const chatId = (await create()).coordinatorRef.chatId
    await say(chatId, 'The marker is plum')
    // A real provider reports its native id after a turn; the fake one has none.
    app.storage.updateChatSessionId(chatId, 'native-1')
    expect((await post('ai/cc/dynamic-set', { chatId, modelId: 'fake-2', thinkingLevel: 'low' })).status).toBe(200)
    await say(chatId, 'What is the marker?')
    expect(app.storage.getChatMeta(chatId)).toMatchObject({ model: 'fake-2', sessionId: 'native-1' })
    expect(getSessionManager().get(chatId)!.params).toMatchObject({ model: 'fake-2', resume: 'native-1' })
    expect(inputs[1]).not.toContain('Recent conversation')
  })

  it('persists model overrides, supports independent resets and rejects invalid settings', async () => {
    const input = {
      name: 'Scout',
      provider: 'fake',
      model: 'fake-1',
      workerModel: 'research',
      backgroundModel: 'light',
    }
    const { agent } = await (await post('agents', input)).json()
    expect(agent).toMatchObject(input)
    expect(app.storage.listAgents()).toContainEqual(expect.objectContaining(input))
    expect((await post('agents/' + agent.id, { workerModel: 2 }, 'PUT')).status).toBe(400)
    expect((await post('agents/' + agent.id, { workerModel: '' }, 'PUT')).status).toBe(200)
    expect(app.storage.getAgentByName('Scout')).toMatchObject({ backgroundModel: 'light' })
    expect(app.storage.getAgent(agent.id)?.workerModel).toBeUndefined()
    app.storage.updateAgent(agent.id, { backgroundModel: '' })
    expect(app.storage.getAgent(agent.id)?.backgroundModel).toBeUndefined()
  })

  it('distinguishes channel conversations from private messages in bot work', () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Scout', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const createSession = (scopeKind: 'app' | 'thread' | 'slack' | 'telegram', channelKind: 'channel' | 'dm') =>
      app.storage.ensureScopedChat({
        agentId: bot.id,
        scopeKind,
        scopeKey: '123',
        channelKind,
        firstStartedAt: Date.now(),
      }).id
    const channels = [
      createSession('app', 'channel'),
      createSession('thread', 'channel'),
      createSession('slack', 'channel'),
    ]
    const dm = createSession('telegram', 'dm')
    const { items } = new CoordinatorService(store, 'studio').work(parent)
    for (const id of channels) expect(items.find((item) => item.chat.chatId === id)?.channelConversation).toBe(true)
    expect(items.find((item) => item.chat.chatId === dm)?.channelConversation).toBe(false)
  })

  it('routes private workers and root threads to their owner, leaving repository threads in the workbench', async () => {
    const bot = app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1' })
    const parent = app.storage.coordinators.openBot(bot.id)
    const p = await create({ ...project(), workspaceId: app.workspaceId })
    const route = async (chatId: number) => (await app.request('/api/coordinators/' + chatId + '/owner')).json()
    const child = (id: number, workspaceId?: number) =>
      allocateExternalChat(app.storage, {
        providerId: 'fake',
        workspaceId,
        binding: {
          parentChatId: id,
          rootCoordinatorChatId: workspaceId ? undefined : id,
          ...(id === parent && { worker: 'private' as const, botId: bot.id }),
          operationId: randomUUID(),
          description: 'Notes',
          model: 'fake-1',
        },
      }).chatId
    const worker = child(parent)
    expect(await route(worker)).toMatchObject({
      owner: { kind: 'bot', botId: bot.id },
      thread: { chatId: worker, title: 'Notes' },
    })
    const root = child(p.coordinatorRef.chatId)
    expect(await route(root)).toMatchObject({ owner: p.coordinatorRef.owner, thread: { chatId: root } })
    expect(await route(child(p.coordinatorRef.chatId, app.workspaceId))).toEqual({
      owner: null,
      workspaceId: app.workspaceId,
    })
  })

  it('resumes only interrupted private assignments in the original chat after startup', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const inbox = coordinatorInbox(store)!
    const make = (worker: 'private' | 'scheduled' | 'heartbeat', status: 'cancelled' | 'running' = 'running') => {
      const turnId = randomUUID()
      const { chatId } = allocateExternalChat(app.storage, {
        providerId: 'fake',
        binding: {
          botId: bot.id,
          parentChatId: parent,
          rootCoordinatorChatId: parent,
          worker,
          operationId: turnId,
          description: 'Read updates',
          model: 'fake-1',
          lastTurn: { turnId, status },
        },
      })
      app.storage.putChatMessage(chatId, {
        message: { id: turnId, role: 'user', parts: [{ type: 'text', text: 'Read updates' }] },
      })
      return chatId
    }
    const task = make('private')
    const others = [make('scheduled'), make('heartbeat'), make('private', 'cancelled')]
    inbox.recover()
    inbox.resumeInterrupted()
    inbox.resumeInterrupted()
    await vi.waitFor(
      () => expect(app.storage.getChatMeta(task)?.metadata?.externalAgent?.lastTurn?.status).toBe('completed'),
      { timeout: 5000 },
    )
    const messages = app.storage.getChatEntry(task)!.messages
    expect(messages).toHaveLength(3)
    expect(messages[1].parts).toMatchObject([{ text: expect.stringContaining('Never repeat an action') }])
    for (const chatId of others) expect(app.storage.getChatEntry(chatId)?.messages).toHaveLength(1)
    expect(inbox.claim(parent, 'check', true)?.batch).toMatchObject([{ report: { chatId: task, status: 'completed' } }])
  })

  it('keeps skipped services out of the home and separates urgent findings from the same run', async () => {
    const store = app.storage.coordinators
    const parent = store.openBot(app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1' }).id)
    const quietHours = { enabled: true, start: '00:00', end: '23:59' }
    await post('coordinators/' + parent + '/heartbeat', {
      enabled: true,
      intervalMinutes: 30,
      prompt: 'Read updates',
      revision: 0,
      quietHours,
    })
    const unchecked = [{ check: 'PostHog', reason: 'Not signed in' }]
    let input = ''
    registerFakeScript('mixed', async function* ({ session }) {
      input = session.userMessage
      yield { type: 'start' }
      await finishCheck(
        [
          { text: 'Urgent', urgent: true },
          { text: 'Routine', urgent: false },
        ],
        unchecked,
      )
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const job = store.heartbeat(parent)!
    await runDueHeartbeat(store, job, job.nextRunAt!)
    expect(input).not.toContain('Plugin status')
    expect(getHeartbeat(store, parent).unchecked).toEqual(unchecked)
    const immediate = store.wakes.claim('studio', parent, 'now', { background: true, quiet: true })
    expect(immediate.map((w) => w.report.result)).toEqual(['Urgent'])
    expect(store.wakes.claim('studio', parent, 'later', { background: true }).map((w) => w.report.result)).toEqual([
      'Routine',
    ])
    registerFakeScript('missing', async function* () {
      yield { type: 'start' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const next = store.heartbeat(parent)!
    await runDueHeartbeat(store, next, next.nextRunAt!)
    expect(getHeartbeat(store, parent).error).toContain('heartbeat_finish')
  })

  it('preserves repeat windows and validates their bounds on both save paths', async () => {
    const store = app.storage.coordinators
    const parent = store.openBot(app.storage.createAgent({ name: 'Morning', provider: 'fake', model: 'fake-1' }).id)
    const path = 'coordinators/' + parent + '/schedules'
    const input = {
      name: 'News',
      prompt: 'Read news',
      time: '08:15',
      days: [1, 2],
      intervalMinutes: 30,
      enabled: true,
      revision: 0,
    }
    for (const bad of [{ intervalMinutes: 14 }, { endTime: '08:15' }, { endTime: '07:00' }]) {
      expect((await post(path, { action: 'save', input: { ...input, ...bad } })).status).toBe(400)
    }
    beginChatTurn(parent, 'schedule', { userText: 'Run every half hour' })
    try {
      const saved = (await coordinatorTool(store, parent, 'bot_schedule_save', input, ['fake'])) as {
        id: number
        revision: number
      }
      expect(saved).toMatchObject({ intervalMinutes: 30, endTime: '23:59' })
      const response = await post(path, {
        action: 'save',
        input: { ...input, id: saved.id, revision: saved.revision, endTime: '10:15' },
      })
      expect(response.ok).toBe(true)
      expect(app.storage.getCronjobById(saved.id)?.schedule).toMatchObject({ intervalMinutes: 30, endTime: '10:15' })
    } finally {
      emitChatTurnFinished({ chatId: parent, turnId: 'schedule', status: 'completed' })
    }
  })

  it('reports an interrupted private turn once without replaying work or replacing a recorded result', () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Sam', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const inbox = coordinatorInbox(store)!
    for (const turnId of ['lost', 'saved']) {
      const { chatId } = allocateExternalChat(app.storage, {
        providerId: 'fake',
        binding: {
          botId: bot.id,
          parentChatId: parent,
          rootCoordinatorChatId: parent,
          worker: 'private',
          operationId: randomUUID(),
          model: 'fake-1',
          description: turnId,
          lastTurn: { turnId, status: 'running' },
        },
      })
      if (turnId === 'saved') inbox.record(inbox.source(chatId)!, turnId)
    }
    inbox.recover()
    inbox.recover()
    const batch = inbox.claim(parent, 'receive', true)!
    expect(batch.batch.map((w) => w.report.status).sort()).toEqual(['completed', 'interrupted'])
    inbox.settle(batch, 'done')
    inbox.recover()
    expect(inbox.claim(parent, 'again', true)).toBeUndefined()
    expect(store.botThreads(bot.id, parent)).toHaveLength(2)
  })

  it('routes a spec notice only to its originating bot and deduplicates it', () => {
    const store = app.storage.coordinators
    const open = (name: string) =>
      store.openBot(app.storage.createAgent({ name, provider: 'fake', model: 'fake-1' }).id)
    const parent = open('One')
    const other = open('Two')
    const chat = app.storage.createChat({
      tp: 'workflow-agent',
      title: 'Spec',
      updatedAt: Date.now(),
      metadata: { assistantSpec: { projectId: 1, botChatId: parent } },
    })
    const inbox = coordinatorInbox(store)!
    expect(inbox.specNotice(chat, other, 'question', 'Ask')).toBe(false)
    for (let i = 0; i < 2; i++) expect(inbox.specNotice(chat, parent, 'question', 'Ask')).toBe(true)
    expect(inbox.claim(other, 'other', true)).toBeUndefined()
    expect(inbox.claim(parent, 'origin', true)?.batch).toMatchObject([
      { report: { status: 'spec_update', result: 'Ask' } },
    ])
  })

  it('scopes recurring tasks to the home, runs a due slot once and records the execution', async () => {
    const store = app.storage.coordinators
    const makeBot = (name: string) =>
      store.openBot(app.storage.createAgent({ name, provider: 'fake', model: 'fake-1', workerModel: 'worker' }).id)
    const parent = makeBot('Alex')
    registerCoordinator(parent)
    const other = makeBot('Pip')
    const path = 'coordinators/' + parent + '/schedules'
    const input = {
      name: 'Weekly review',
      enabled: true,
      prompt: 'Read the notes',
      revision: 0,
      time: '08:30',
      days: [1],
    }
    expect((await post(path, { action: 'save', input: { ...input, days: [] } })).status).toBe(400)
    beginChatTurn(parent, 'weekly')
    try {
      await coordinatorTool(store, parent, 'bot_schedule_save', input, ['fake'])
      expect(await coordinatorTool(store, parent, 'bot_schedule_list', {}, ['fake'])).toMatchObject([
        { name: input.name },
      ])
    } finally {
      emitChatTurnFinished({ chatId: parent, turnId: 'weekly', status: 'completed' })
    }
    const job = app.storage.listCronjobs()[0]
    const { id, updatedAt: revision } = job
    expect(job.coordinatorChatId).toBe(parent)
    expect(await (await app.request('/api/cronjobs')).json()).toMatchObject({ cronjobs: [] })
    for (const action of ['run', 'delete']) {
      expect((await post('coordinators/' + other + '/schedules', { action, id, revision })).status).toBe(404)
    }
    expect((await post(path, { action: 'save', input: { ...input, id } })).status).toBe(409)
    await Promise.all([1, 2].map(() => runBotSchedule(store, job, job.nextRunAt!)))
    const runs = app.storage.listCronjobRuns(id)
    expect(runs).toMatchObject([{ status: 'success' }])
    expect(app.storage.getCronjobById(id)!.nextRunAt).toBeGreaterThan(job.nextRunAt!)
    expect(await (await app.request('/api/' + path)).json()).toMatchObject({ items: [{ lastChatId: runs[0].chatId }] })
    expect(new CoordinatorService(store, 'studio').work(parent).items).toMatchObject([
      { worker: 'scheduled', state: 'completed', model: 'worker' },
    ])
    expect((await post(path, { action: 'delete', id, revision })).status).toBe(200)
    expect(app.storage.getCronjobById(id)).toBeUndefined()
    await coordinatorInbox(store)!.drain(parent)
    await vi.waitFor(() => expect(app.storage.getChatEntry(parent)?.messages).toHaveLength(1))
  })

  it('waits for one-time site write approval on a scheduled run', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Publisher', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const input = {
      name: 'Weekly post',
      enabled: true,
      prompt: 'Publish to Xiaohongshu',
      revision: 0,
      time: '08:30',
      days: [1],
    }
    await post('coordinators/' + parent + '/schedules', { action: 'save', input })
    const job = app.storage.listCronjobs()[0]
    const decisions: string[] = []
    registerFakeScript('scheduled-write', async function* ({ session }) {
      yield { type: 'start' }
      if (session.userMessage.includes('Scheduled task')) {
        const [chatId] = store.botThreads(bot.id, parent)
        const result = await requestOperonElicitation(chatId, {
          message: 'Allow xiaohongshu.publish once?',
          meta: { tool_name: 'confirm_site_write', tool_params: { command: 'xiaohongshu.publish' } },
        })
        decisions.push(result.action)
      }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const run = runBotSchedule(store, job, job.nextRunAt!)
    const service = new CoordinatorService(store, 'studio')
    await vi.waitFor(() =>
      expect(service.work(parent).items).toMatchObject([{ worker: 'scheduled', state: 'needs_input' }]),
    )
    const [chatId] = store.botThreads(bot.id, parent)
    const [approval] = listPendingApprovals(chatId)
    expect(approval).toMatchObject({
      toolName: 'confirm_site_write',
      userFacing: true,
      toolInput: { command: 'xiaohongshu.publish' },
    })
    expect(app.storage.notificationList({})).toMatchObject([{ kind: 'chat_needs_input', chatId, agentId: bot.id }])
    expect(decisions).toEqual([])
    const response = await post('ai/permission-response', { chatId, id: approval.approvalId, outcome: 'allow' })
    expect(await response.json()).toEqual({ success: true })
    await run
    expect(decisions).toEqual(['accept'])
    expect(listPendingApprovals(chatId)).toEqual([])
    expect(app.storage.listCronjobRuns(job.id)).toMatchObject([{ chatId, status: 'success' }])
  })

  it('saves quiet hours on the bot host without moving the next check or resetting legacy edits', async () => {
    const store = app.storage.coordinators
    const open = (name: string) =>
      store.openBot(app.storage.createAgent({ name, provider: 'fake', model: 'fake-1' }).id)
    const parent = open('A')
    const other = open('B')
    const path = 'coordinators/' + parent + '/heartbeat'
    const request = { enabled: true, intervalMinutes: 60, prompt: 'Check inbox', revision: 0 }
    const initial = await (await post(path, request)).json()
    expect(initial).toMatchObject({
      quietHours: { enabled: true, start: '23:00', end: '08:00' },
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
    const update = { ...request, revision: initial.revision }
    const quietHours = { enabled: true, start: '12:30', end: '14:00' }
    for (const start of ['24:00', '13:60', '1:02', '']) {
      expect((await post(path, { ...update, quietHours: { ...quietHours, start } })).status).toBe(400)
    }
    const next = await (await post(path, { ...update, quietHours })).json()
    expect(next).toMatchObject({ nextRunAt: initial.nextRunAt, quietHours })
    expect((await post(path, { ...update, quietHours: initial.quietHours })).status).toBe(409)
    const legacy = await (await post(path, { ...update, revision: next.revision })).json()
    expect(legacy.quietHours).toEqual(quietHours)
    const local = (h: number, m = 0) => new Date(2026, 11, 1, h, m)
    expect(quietUntil(store, parent, local(12, 30))).toBe(local(14).getTime())
    expect(quietUntil(store, parent, local(14))).toBeUndefined()
    expect(quietUntil(store, other, local(12, 30))).toBeUndefined()
    expect(quietUntil(store, other, local(23))).toBe(new Date(2026, 11, 2, 8).getTime())
    expect(quietUntil(store, other, local(7, 59))).toBe(local(8).getTime())
    expect(quietUntil(store, other, local(8))).toBeUndefined()
  })

  it('queues checks across restart, lets urgent and private outcomes through, and wakes at the host boundary', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const make = (worker: 'heartbeat' | 'private') =>
      allocateExternalChat(app.storage, {
        providerId: 'fake',
        binding: {
          botId: bot.id,
          parentChatId: parent,
          rootCoordinatorChatId: parent,
          worker,
          operationId: randomUUID(),
          model: 'fake-1',
          description: worker,
        },
      }).chatId
    const check = make('heartbeat')
    const task = make('private')
    const inbox = coordinatorInbox(store)!
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 11, 2, 7, 59))
      const report = (id: number, turnId: string, text: string) =>
        inbox.record(inbox.source(id)!, turnId, {
          id: turnId,
          role: 'assistant',
          parts: [{ type: 'text', text }],
          metadata: { heartbeatResult: { findings: [{ text, urgent: turnId === 'urgent' }] } },
        })
      for (let i = 0; i < 21; i++) report(check, 'ordinary-' + i, 'Daily stats')
      expect(inbox.claim(parent, 'interactive', false)).toBeUndefined()
      report(check, 'urgent', 'Alarm now')
      report(task, 'requested', 'As requested')
      const immediate = inbox.claim(parent, 'immediate', true)!
      expect(immediate.batch.map((w) => w.report.result).sort()).toEqual(['Alarm now', 'As requested'])
      inbox.settle(immediate, 'done')
      inbox.dispose()
      const run = vi.fn<typeof runChatTurn>().mockRejectedValue(new ChatBusyError())
      const restored = new CoordinatorInbox(store, 'studio', run)
      coordinatorLifecycle(store).setInbox(restored)
      restored.recover()
      await vi.advanceTimersByTimeAsync(59000)
      expect(run).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      expect(run).toHaveBeenCalledTimes(1)
      const first = restored.claim(parent, 'morning', true)!
      expect(first.batch).toHaveLength(20)
      restored.settle(first, 'done')
      const last = restored.claim(parent, 'last', true)!
      expect(last.batch).toHaveLength(1)
      restored.settle(last, 'done')
      expect(store.wakes.pending('studio', parent)).toBe(false)
    } finally {
      coordinatorInbox(store)?.dispose()
      vi.useRealTimers()
    }
  })

  it('migrates a legacy checklist, detects concurrent edits and reads heartbeat.md on each run', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Watcher', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const path = 'coordinators/' + parent + '/heartbeat'
    const file = join(home, 'bots', String(bot.id), 'heartbeat.md')
    const settings = { enabled: false, intervalMinutes: 80, prompt: '', revision: 0 }
    await post(path, settings)
    app.storage.upsertCronjob({ ...store.heartbeat(parent)!, prompt: 'Legacy check' })
    const read = async () => (await app.request('/api/' + path)).json()
    const old = await read()
    expect(old.prompt).toBe('Legacy check')
    const input = {
      ...settings,
      enabled: true,
      prompt: old.prompt,
      revision: old.revision,
      checklistRevision: old.checklistRevision,
    }
    const saved = await (await post(path, input)).json()
    expect(readFileSync(file, 'utf8')).toBe(old.prompt)
    const edited = '## Reviews\n- Check new reviews.\n'
    writeFileSync(file, edited)
    expect(
      (await post(path, { ...input, revision: saved.revision, checklistRevision: saved.checklistRevision })).status,
    ).toBe(409)
    expect((await read()).prompt).toBe(edited)
    const job = store.heartbeat(parent)!
    await runDueHeartbeat(store, job, job.nextRunAt!)
    const [worker] = store.botThreads(bot.id, parent)
    expect(app.storage.getChatEntry(worker)?.messages[0].parts).toEqual([
      { type: 'text', text: expect.stringContaining(edited.trim()) },
    ])
  })

  it('runs one private heartbeat per slot, keeps it out of Schedule and preserves a disabled check', async () => {
    const bot = app.storage.createAgent({
      name: 'Sam',
      provider: 'fake',
      model: 'fake-1',
      workerModel: 'worker',
      backgroundModel: 'light',
    })
    const open = async (): Promise<OpenCoordinator> =>
      (await post('coordinators/open', { owner: { kind: 'bot', botId: bot.id } })).json()
    const {
      ref: { chatId },
    } = await open()
    registerCoordinator(chatId)
    const path = 'coordinators/' + chatId + '/heartbeat'
    const store = app.storage.coordinators
    expect(await (await app.request('/api/' + path)).json()).toMatchObject({ enabled: false, revision: 0 })
    expect(store.heartbeat(chatId)).toBeUndefined()
    const request = {
      enabled: true,
      intervalMinutes: 30,
      prompt: 'Check for blocked work',
      revision: 0,
      quietHours: { enabled: false, start: '23:00', end: '08:00' },
    }
    expect((await post(path, { ...request, prompt: '' })).status).toBe(400)
    expect((await post(path, request)).status).toBe(200)
    expect((await post(path, request)).status).toBe(409)
    const job = store.heartbeat(chatId)!
    expect(job).toMatchObject({
      coordinatorChatId: chatId,
      taskType: 'bot-heartbeat',
      schedule: { intervalMinutes: 30 },
    })
    expect((await post('cronjobs/' + job.id + '/run', {})).status).toBe(404)
    expect((await app.request('/api/cronjobs/' + job.id, { method: 'DELETE' })).status).toBe(404)
    expect(await (await app.request('/api/cronjobs')).json()).toMatchObject({ cronjobs: [] })
    await Promise.all([runDueHeartbeat(store, job, job.nextRunAt!), runDueHeartbeat(store, job, job.nextRunAt!)])
    const after = store.heartbeat(chatId)!
    expect(after.lastResult?.status).toBe('success')
    expect(after.nextRunAt).toBeGreaterThan(job.nextRunAt!)
    const service = new CoordinatorService(store, 'studio')
    expect(service.work(chatId).items).toEqual([])
    expect(service.work(chatId).heartbeatRuns).toMatchObject([
      { worker: 'heartbeat', state: 'completed', model: 'light', summary: 'ack' },
    ])
    await coordinatorInbox(store)!.drain(chatId)
    await vi.waitFor(() => expect(app.storage.getChatEntry(chatId)?.messages.map((m) => m.role)).toEqual(['assistant']))
    beginChatTurn(chatId, 'user')
    try {
      await runDueHeartbeat(store, after, after.nextRunAt!)
      expect(store.heartbeat(chatId)?.lastRunAt).toBe(after.lastRunAt)
      expect(app.storage.getChatEntry(chatId)?.messages).toHaveLength(1)
    } finally {
      emitChatTurnFinished({ chatId, turnId: 'user', status: 'completed' })
    }
    const next = store.heartbeat(chatId)!
    expect((await post(path, { ...request, enabled: false, revision: job.updatedAt })).status).toBe(200)
    await open()
    await runDueHeartbeat(store, next, next.nextRunAt!)
    expect(store.heartbeat(chatId)).toMatchObject({ id: job.id, enabled: false })
    expect(app.storage.getChatEntry(chatId)?.messages).toHaveLength(1)
  })

  it('lets the bot home keep its own memory files and tells a resumed session about changes once', async () => {
    const inputs: string[] = []
    registerFakeScript('bot-memory', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const store = app.storage.coordinators
    const service = new CoordinatorService(store, 'studio')
    const bot = app.storage.createAgent({ name: 'Sol', provider: 'fake', model: 'fake-1' })
    const {
      ref: { chatId },
      cwd,
    } = await service.open({ kind: 'bot', botId: bot.id })
    const directory = join(cwd, '..')
    writeFileSync(join(directory, 'memory.md'), '# Preferences\n- Short answers')
    writeFileSync(join(directory, 'soul.md'), 'Home voice')
    await say(chatId, 'Remember I prefer short answers')
    const params = getSessionManager().get(chatId)!.params
    expect(params).toMatchObject({ coordinationOnly: true, allowFileTools: true, writableDirs: [directory] })
    expect(params.instructions).toContain('Home voice')
    // The old notes moved to a memory file of their own; memory.md is now their index.
    expect(readFileSync(join(directory, 'user_profile.md'), 'utf8')).toContain('- Short answers')
    expect(params.instructions).toContain('(user_profile.md)')
    expect(params.instructions).not.toContain('- Short answers')
    expect(params.instructions).not.toMatch(/editMemory|MEMORY_READY|bot_day_note|memory_search|bot_memory/)
    const heartbeat = botInstructions(directory, 'heartbeat')
    expect(heartbeat).toContain('Read only')
    expect(heartbeat).toContain('heartbeat_finish')
    expect(heartbeat).toContain('Never edit anything in that folder')
    expect(heartbeat).not.toContain('Home voice')
    expect(botInstructions(directory, 'scheduled')).toContain('Use the normal approval interface')
    beginChatTurn(chatId, 'edit')
    try {
      for (const name of ['bot_memory', 'memory_search', 'bot_day_note']) {
        await expect(coordinatorTool(store, chatId, name, {}, ['fake'])).rejects.toThrow()
      }
      await expect(
        coordinatorTool(
          store,
          chatId,
          'helper_start',
          { title: 'Preference', prompt: 'Short answers', editMemory: true },
          ['fake'],
        ),
      ).rejects.toThrow()
    } finally {
      emitChatTurnFinished({ chatId, turnId: 'edit', status: 'completed' })
    }
    app.storage.updateChatSessionId(chatId, 'native-1')
    // What the home's file tools would do: a memory file and its index line.
    writeFileSync(
      join(directory, 'feedback_tone.md'),
      '---\nname: tone\ndescription: plain words\ntype: feedback\n---\nPlain words.\n',
    )
    appendFileSync(join(directory, 'memory.md'), '- [tone](feedback_tone.md) — plain words\n')
    await say(chatId, 'Next')
    expect(app.storage.getChatMeta(chatId)?.sessionId).toBe('native-1')
    expect(inputs.at(-1)).toContain('operon-context-update')
    expect(inputs.at(-1)).toContain('(feedback_tone.md)')
    expect(inputs.at(-1)).not.toContain('Recent conversation')
    await say(chatId, 'Again')
    expect(inputs.at(-1)).not.toContain('operon-context-update')
    expect(existsSync(join(directory, 'days'))).toBe(false)
  })

  it('keeps two private workers independent while the home is free and resumes only the selected task', async () => {
    const store = app.storage.coordinators
    const service = new CoordinatorService(store, 'studio')
    const bot = app.storage.createAgent({
      name: 'Sam',
      provider: 'fake',
      model: 'fake-1',
      workerModel: 'worker',
      instructions: 'Careful reviewer',
      canDelegate: false,
    })
    const other = app.storage.createAgent({ name: 'Pip', provider: 'fake', model: 'fake-1' })
    const {
      ref: { chatId },
      cwd,
    } = await service.open({ kind: 'bot', botId: bot.id })
    const otherId = store.openBot(other.id)
    const tool = (name: string, args: Record<string, unknown>, id = chatId) =>
      coordinatorTool(store, id, name, args, ['fake'])
    const finish = (id: number, turnId: string) => emitChatTurnFinished({ chatId: id, turnId, status: 'completed' })
    registerFakeScript('private-work', async function* ({ session, delay }) {
      yield { type: 'start' }
      if (session.userMessage === 'hold') await delay(30000)
      if (
        session.userMessage.includes('Can we keep talking?') ||
        session.userMessage.startsWith('Background outcomes.')
      ) {
        sendToUser(chatId, { text: 'ack' })
      }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    await expect(tool('helper_start', { title: 'Wrong', prompt: 'go' })).rejects.toThrow('user turn required')
    beginChatTurn(chatId, 'first', { userText: 'Check two reports' })
    try {
      writeFileSync(join(cwd, '..', 'memory.md'), '- [Preferences](user_preferences.md) — Private preferences\n')
      await expect(tool('helper_start', { title: 'Wrong', prompt: 'go', bot_id: other.id })).rejects.toThrow()
      await Promise.all(
        ['One', 'Two', 'One'].map((title) =>
          tool('helper_start', { title, prompt: 'hold', directory: title === 'Two' ? 'new' : 'shared' }),
        ),
      )
      expect(service.work(chatId).items.map((i) => i.state)).toEqual(['working', 'working'])
      expect(await tool('external_agent_list', {})).toEqual([])
      expect(service.work(otherId).items).toEqual([])
    } finally {
      finish(chatId, 'first')
    }
    await say(chatId, 'Can we keep talking?')
    expect(app.storage.notificationList({})).toMatchObject([
      { kind: 'bot_message', agentId: bot.id, chatId, body: 'ack' },
    ])
    const items = service.work(chatId).items
    const home = getSessionManager().get(chatId)!
    expect(home.params.model).toBe('fake-1')
    expect(home.params.coordinationOnly).toBe(true)
    expect(home.params.instructions).toContain('helper_start')
    expect(home.params.instructions).toContain('Private preferences')
    for (const item of items) {
      const child = getSessionManager().get(item.chat.chatId)!
      expect(child.params.model).toBe('worker')
      expect(child.params.instructions).not.toMatch(/personal assistant|NO_REPLY|bot_schedule_save/)
      expect(child).not.toBe(home)
      expect(child.params.coordinationOnly).toBeUndefined()
      expect(child.params.cwd).toBe(item.title === 'Two' ? join(cwd, '..', 'chat-' + item.chat.chatId) : cwd)
      if (item.title === 'Two')
        expect(child.params.instructions).toContain(join(cwd, 'outputs', 'task-' + item.chat.chatId))
      expect(child.params.instructions).toContain('Careful reviewer')
      expect(child.params.instructions).toContain('Private preferences')
      expect(child.params.instructions).not.toContain('bot_day_note')
      expect(child.params.instructions).not.toContain('bot_memory')
      expect(child.params.instructions).not.toContain('helper_start')
      expect(item).toMatchObject({ state: 'working', worker: 'private', botId: bot.id })
    }
    const workerId = items[0].chat.chatId
    const [host, peer] = InMemoryTransport.createLinkedPair()
    const notes = new Client({ name: 'notes', version: '1' })
    await buildExternalAgentMcpServer(['fake'], workerId, app.storage, true).connect(host)
    await notes.connect(peer)
    try {
      expect((await notes.listTools()).tools.map((t) => t.name)).toEqual(['helper_report_progress'])
      const call = (name: string, args: Record<string, unknown>) => notes.callTool({ name, arguments: args })
      for (let i = 0; i < 2; i++)
        expect((await call('helper_report_progress', { text: 'One milestone' })).isError).not.toBe(true)
      const delivery = coordinatorInbox(store)!.claim(chatId, 'milestone', true)!
      expect(delivery.batch).toMatchObject([{ report: { status: 'progress', result: 'One milestone' } }])
      coordinatorInbox(store)!.settle(delivery, 'done')
      for (const name of ['bot_day_note', 'memory_search', 'bot_memory', 'helper_start']) {
        expect((await call(name, {})).isError).toBe(true)
      }
    } finally {
      await notes.close()
    }
    const history = await app.request('/api/chat-history/' + workerId + '?limit=10')
    expect(await history.json()).toMatchObject({ parentChat: { chatId, botWorker: true } })
    for (const id of [chatId, workerId]) {
      expect((await post('ai/cc/dynamic-set', { chatId: id, modelId: 'override', modeId: 'override' })).status).toBe(
        409,
      )
      expect(app.storage.getChatMeta(id)?.model).not.toBe('override')
      expect(app.storage.getChatMeta(id)?.metadata?.modeId).not.toBe('override')
    }
    const task_id = 'ext-' + items[0].chat.chatId
    beginChatTurn(otherId, 'foreign')
    try {
      await expect(tool('helper_continue', { task_id, prompt: 'change' }, otherId)).rejects.toThrow('task unavailable')
    } finally {
      finish(otherId, 'foreign')
    }
    beginChatTurn(chatId, 'second', { userText: 'Stop them, then revise one' })
    try {
      await expect(tool('helper_stop', { task_id, turn_id: 'stale' })).rejects.toThrow('turn changed')
      for (const item of items) {
        expect(await tool('helper_stop', { task_id: 'ext-' + item.chat.chatId, turn_id: item.turnId })).toMatchObject({
          delivery: 'stopped',
        })
      }
      await vi.waitFor(() => expect(service.work(chatId).items.map((i) => i.state)).toEqual(['cancelled', 'cancelled']))
      app.storage.updateAgent(bot.id, { workerModel: 'another' })
      expect(await tool('helper_continue', { task_id, prompt: 'finish' })).toMatchObject({ state: 'accepted' })
      await vi.waitFor(() =>
        expect(service.work(chatId).items.find((i) => i.chat.chatId === items[0].chat.chatId)?.summary).toBe('ack'),
      )
      expect(app.storage.notificationList({}).some((row) => row.chatId === workerId)).toBe(false)
      expect(getSessionManager().get(workerId)?.params.model).toBe('worker')
      expect(await tool('helper_list', {})).toHaveLength(2)
      expect(app.storage.getChatEntry(chatId)?.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    } finally {
      finish(chatId, 'second')
    }
    await coordinatorInbox(store)!.drain(chatId)
    await vi.waitFor(() =>
      expect(app.storage.getChatEntry(chatId)?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']),
    )
    expect(JSON.stringify(app.storage.getChatEntry(chatId)?.messages)).not.toContain('task_id')
  })

  it('exposes helper controls only to a bot home and rejects recursive work and delegation when disabled', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1', canDelegate: false })
    const parent = store.openBot(bot.id)
    const connect = async (chatId: number) => {
      const [host, peer] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'test', version: '1' })
      await buildExternalAgentMcpServer(['fake'], chatId, app.storage).connect(host)
      await client.connect(peer)
      return client
    }
    const home = await connect(parent)
    const start = { name: 'helper_start', arguments: { title: 'Research', prompt: 'Check the report' } }
    const project_id = app.storage.getWorkspace(app.workspaceId)!.projectId
    const createTask = { name: 'board_create', arguments: { project_id, title: 'Review' } }
    expect((await home.callTool(createTask)).isError).toBe(true)
    beginChatTurn(parent, 'user', { userText: 'Research and add a board task' })
    try {
      const names = (await home.listTools()).tools.map((t) => t.name)
      expect(names).toEqual(
        expect.arrayContaining([
          'helper_start',
          'workspace_list',
          'workspace_create',
          'conversation_list_waiting',
          'github_pr_create',
          'board_create',
        ]),
      )
      expect(names).not.toContain('spec_start')
      expect(names).not.toContain('board_dispatch')
      expect((await home.callTool(createTask)).isError).not.toBe(true)
      expect(app.storage.taskGetByNumber(project_id, 1)?.title).toBe('Review')
      expect(
        (await home.callTool({ ...createTask, arguments: { ...createTask.arguments, target_node_id: 'other' } }))
          .isError,
      ).toBe(true)
      app.storage.updateAgent(bot.id, { canDelegate: true })
      expect((await home.listTools()).tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(['board_dispatch', 'coding_list_agents', 'external_agent_run']),
      )
      app.storage.updateAgent(bot.id, { canDelegate: false })
      expect(names).not.toContain('external_agent_run')
      expect((await home.callTool({ name: 'external_agent_run', arguments: {} })).isError).toBe(true)
      expect((await home.callTool(start)).isError).not.toBe(true)
      const child = await connect(store.botThreads(bot.id, parent)[0])
      expect((await child.listTools()).tools).toEqual([])
      expect((await child.callTool(start)).isError).toBe(true)
      await child.close()
    } finally {
      emitChatTurnFinished({ chatId: parent, turnId: 'user', status: 'completed' })
      await home.close()
    }
  })

  it('edits monitoring from the bot conversation with both revisions and deletes only its own schedule', async () => {
    const store = app.storage.coordinators
    const open = (name: string) =>
      store.openBot(app.storage.createAgent({ name, provider: 'fake', model: 'fake-1' }).id)
    const parent = open('Monitor')
    const other = open('Other')
    const tool = (name: string, args: Record<string, unknown> = {}) =>
      coordinatorTool(store, parent, name, args, ['fake'])
    beginChatTurn(parent, 'edit', { userText: 'Watch for outages' })
    beginChatTurn(other, 'other', { userText: 'Delete the schedule' })
    try {
      const { revision, checklistRevision } = (await tool('bot_heartbeat_get')) as {
        revision: number
        checklistRevision: string
      }
      const input = { revision, checklistRevision, enabled: true, intervalMinutes: 30, prompt: 'Check outages' }
      await expect(tool('bot_heartbeat_save', { ...input, intervalMinutes: 1 })).rejects.toThrow()
      await expect(tool('bot_heartbeat_save', input)).resolves.toMatchObject({ prompt: input.prompt })
      await expect(tool('bot_heartbeat_save', input)).rejects.toThrow()
      const current = store.heartbeat(parent)!
      await expect(tool('bot_heartbeat_save', { ...input, revision: current.updatedAt })).rejects.toThrow()
      const job = (await tool('bot_schedule_save', {
        name: 'Daily',
        enabled: true,
        prompt: 'Read notes',
        revision: 0,
        time: '08:30',
        days: [1],
      })) as { id: number; revision: number }
      const remove = { id: job.id, revision: job.revision }
      await expect(coordinatorTool(store, other, 'bot_schedule_delete', remove, ['fake'])).rejects.toThrow()
      await expect(tool('bot_schedule_delete', remove)).resolves.toEqual({ deleted: true })
      expect(store.heartbeat(parent)?.enabled).toBe(true)
    } finally {
      emitChatTurnFinished({ chatId: parent, turnId: 'edit', status: 'completed' })
      emitChatTurnFinished({ chatId: other, turnId: 'other', status: 'completed' })
    }
  })

  it('delivers explicit bot messages and keeps private notes and failed checks off history and the live stream', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    const worker = allocateExternalChat(app.storage, {
      providerId: 'fake',
      binding: {
        botId: bot.id,
        parentChatId: parent,
        rootCoordinatorChatId: parent,
        worker: 'heartbeat',
        operationId: randomUUID(),
        model: 'fake-1',
        description: 'Heartbeat',
      },
    }).chatId
    const inbox = coordinatorInbox(store)!
    const source = inbox.source(worker)!
    inbox.record(source, 'error', undefined, '404 raw provider error')
    expect(store.wakes.pending('studio', parent)).toBe(false)
    const inputs: string[] = []
    let output = 'Reconnect PostHog'
    registerFakeScript('report', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      if (output === 'Reconnect PostHog') sendToUser(parent, { text: output })
      if (output) {
        yield { type: 'text-start', id: 'answer' }
        yield { type: 'text-delta', id: 'answer', text: output.slice(0, 3) }
        yield { type: 'text-delta', id: 'answer', text: output.slice(3) }
        yield { type: 'text-end', id: 'answer' }
      }
      if (output === 'partial') yield { type: 'error', error: '404 upstream error' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const report = async () => {
      const requestId = 'coordinator-report-' + randomUUID()
      inbox.record(source, requestId, {
        id: requestId,
        role: 'assistant',
        parts: [],
        metadata: { heartbeatResult: { findings: [{ text: 'Service down', urgent: true }] } },
      })
      const delivery = inbox.claim(parent, requestId, true)!
      const turn = await runChatTurn(
        { chatId: parent, requestId, messages: [], skipSnapshot: true },
        {
          userFacing: false,
          skipUserMessagePersistence: true,
          coordinatorDelivery: delivery,
        },
      )
      const result = await turn.ended
      return { result, chunks: turn.stream.snapshotChunks() }
    }
    expect(JSON.stringify((await report()).chunks)).toContain(output)
    expect(inputs[0]).toContain('send_to_user')
    expect(inputs[0]).toContain('one-line private note')
    expect(app.storage.notificationList({})).toMatchObject([
      { kind: 'bot_message', chatId: parent, agentId: bot.id, body: output, title: 'Monitor' },
    ])
    expect(store.wakes.recentHeartbeatNotices(parent)).toMatchObject([{ text: output }])
    await getSessionManager().destroy(parent, 'rebuild')
    for (output of ['', 'Routine check', '[[NO_REPLY]]', 'NO_REPLY', 'NO_REPLY残\n']) {
      const quiet = await report()
      expect(quiet.chunks).toEqual([])
      expect(quiet.result.message).toBeUndefined()
      expect(quiet.result.status).toBe('completed')
    }
    expect(inputs[1]).toContain('Already told the user')
    expect(inputs[1]).toContain('Reconnect PostHog')
    output = 'partial'
    const failed = await report()
    expect(failed.chunks).toEqual([])
    expect(failed.result.status).toBe('failed')
    expect(failed.result.message).toBeUndefined()
    expect(app.storage.notificationList({})).toMatchObject([{ kind: 'bot_message', body: 'Reconnect PostHog' }])
    expect(store.wakes.pending('studio', parent)).toBe(false)
    expect(app.storage.getChatEntry(parent)?.messages).toHaveLength(1)
    output = 'NO_REPLY'
    const response = await post('ai/chat', {
      chatId: parent,
      ...provider,
      messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Spell the marker' }] }],
    })
    await response.text()
    expect(app.storage.getChatEntry(parent)?.messages).toHaveLength(3)
    expect(app.storage.notificationList({})).toMatchObject([{ kind: 'bot_message', agentId: bot.id, chatId: parent }])
  })

  it('declines unattended permissions and carries the last completed time across a failed check', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1' })
    const parent = store.openBot(bot.id)
    await post('coordinators/' + parent + '/heartbeat', {
      enabled: true,
      intervalMinutes: 30,
      prompt: 'Read accounts',
      revision: 0,
    })
    const prompts: string[] = []
    const decisions: string[] = []
    registerFakeScript('unattended', async function* ({ session }) {
      prompts.push(session.userMessage)
      yield { type: 'start' }
      if (prompts.length === 2) {
        yield { type: 'error', error: 'provider unavailable' }
      } else {
        const id = randomUUID()
        yield { type: 'tool-call', toolCallId: id, toolName: 'Read', input: {}, dynamic: true } as RuntimeStreamPart
        yield {
          type: 'tool-approval-request',
          approvalId: id,
          toolCall: { toolCallId: id, toolName: 'Read', input: {} },
        } as RuntimeStreamPart
        decisions.push((await session.waitForPermission(id)).type)
        await finishCheck()
        yield { type: 'text-start', id: 'reply' }
        yield { type: 'text-delta', id: 'reply', text: 'NO_CHANGE' }
        yield { type: 'text-end', id: 'reply' }
      }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const run = async () => {
      const job = store.heartbeat(parent)!
      await runDueHeartbeat(store, job, job.nextRunAt!)
      return store.heartbeat(parent)!.lastResult!
    }
    const first = await run()
    expect(first.status).toBe('success')
    expect((await run()).status).toBe('error')
    expect((await run()).status).toBe('success')
    expect(prompts[0]).toContain('Last completed check: none recorded')
    for (const prompt of prompts.slice(1)) expect(prompt).toContain(new Date(first.finishedAt).toISOString())
    expect(decisions).toEqual(['deny', 'deny'])
    expect(store.wakes.pending('studio', parent)).toBe(false)
    const [worker] = store.botThreads(bot.id, parent)
    expect(await requestOperonElicitation(worker, { message: 'Allow this site?' })).toEqual({ action: 'decline' })
  }, 20_000)

  it('keeps quiet checks out of the chat and never treats a report as a new order', async () => {
    const store = app.storage.coordinators
    const bot = app.storage.createAgent({ name: 'Monitor', provider: 'fake', model: 'fake-1', canDelegate: true })
    const parent = store.openBot(bot.id)
    registerFakeScript('quiet-check', async function* () {
      await finishCheck()
      yield { type: 'start' }
      yield { type: 'text-start', id: 'check' }
      yield { type: 'text-delta', id: 'check', text: 'NO_CHANGE' }
      yield { type: 'text-end', id: 'check' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    await post('coordinators/' + parent + '/heartbeat', {
      enabled: true,
      intervalMinutes: 60,
      prompt: 'Check inbox',
      revision: 0,
    })
    const job = store.heartbeat(parent)!
    await runDueHeartbeat(store, job, job.nextRunAt!)
    const work = new CoordinatorService(store, 'studio').work(parent)
    expect(work.items).toEqual([])
    expect(work.heartbeatRuns).toMatchObject([{ state: 'completed', summary: 'NO_CHANGE' }])
    expect(getSessionManager().get(store.botThreads(bot.id, parent)[0])).toBeUndefined()
    beginChatTurn(parent, 'bot-report-test')
    try {
      for (const name of [
        'helper_start',
        'helper_continue',
        'helper_stop',
        'bot_memory',
        'bot_heartbeat_save',
        'bot_schedule_delete',
        'external_agent_run',
      ]) {
        await expect(coordinatorTool(store, parent, name, {}, ['fake'])).rejects.toThrow('Background reports')
      }
    } finally {
      emitChatTurnFinished({ chatId: parent, turnId: 'bot-report-test', status: 'completed' })
    }
    expect(app.storage.getChatEntry(parent)?.messages).toEqual([])
  })

  it('limits notes to one owner, rejects stale or redirected writes and retires Assistant opens', async () => {
    expect((await post('coordinators/open', { owner: { kind: 'assistant' } })).status).toBe(400)
    const p = await create()
    const path = 'coordinators/' + p.coordinatorRef.chatId + '/memory'
    const first = (await (await app.request('/api/' + path)).json()) as { text: string; revision: string }
    expect(first.text).toBe('')
    expect((await post(path, { ...first, text: 'Project note' })).status).toBe(200)
    expect((await post(path, { ...first, text: 'Stale note' })).status).toBe(409)
    await say(p.coordinatorRef.chatId, 'check')
    expect(getSessionManager().get(p.coordinatorRef.chatId)!.params.instructions).toContain('Project note')
    const alex = app.storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1', canDelegate: false })
    const robin = app.storage.createAgent({ name: 'Robin', provider: 'fake', model: 'fake-1', canDelegate: true })
    const open = async (botId: number): Promise<OpenCoordinator> =>
      (await post('coordinators/open', { owner: { kind: 'bot', botId } })).json()
    const a = await open(alex.id)
    const b = await open(robin.id)
    const aPath = 'coordinators/' + a.ref.chatId
    const bPath = 'coordinators/' + b.ref.chatId
    expect((await post(aPath + '/memory', { ...first, text: 'Private note' })).status).toBe(200)
    expect(await (await app.request('/api/' + bPath + '/memory')).json()).toMatchObject({
      text: expect.stringContaining('user_role.md'),
    })
    expect(await (await app.request('/api/' + bPath + '/soul')).json()).toMatchObject({
      text: expect.stringContaining('# Soul'),
    })
    expect((await post(aPath + '/soul', { ...first, text: 'Speak gently' })).status).toBe(200)
    expect((await post(aPath + '/soul', { ...first, text: 'Conflict' })).status).toBe(409)
    expect((await app.request('/api/coordinators/' + p.coordinatorRef.chatId + '/soul')).status).toBe(404)
    mkdirSync(join(a.cwd, 'outputs'))
    writeFileSync(join(a.cwd, 'outputs', 'report.md'), 'Report')
    writeFileSync(join(a.cwd, 'scratch.md'), 'Scratch')
    expect(await (await app.request('/api/' + aPath + '/outputs')).json()).toMatchObject({
      files: [{ relativePath: 'report.md' }],
    })
    expect(await (await app.request('/api/' + bPath + '/outputs')).json()).toMatchObject({ files: [] })
    symlinkSync(join(a.cwd, 'outputs'), join(b.cwd, 'outputs'))
    expect((await app.request('/api/' + bPath + '/outputs')).status).toBe(422)
    expect((await app.request('/api/' + aPath + '/audit')).status).toBe(404)
    await say(a.ref.chatId, 'hello')
    const prompt = getSessionManager().get(a.ref.chatId)!.params.instructions
    expect(prompt).toContain('Private note')
    expect(prompt).toContain('Speak gently')
    expect(prompt).not.toContain('Project note')
    expect(prompt).not.toContain('external_agent_run')
    await say(b.ref.chatId, 'hello')
    const otherPrompt = getSessionManager().get(b.ref.chatId)!.params.instructions
    expect(otherPrompt).toContain('explicitly asks you to delegate')
    expect(otherPrompt).not.toContain('Private note')
    expect(otherPrompt).not.toContain('Speak gently')
    expect(otherPrompt).toContain('# Soul')
    expect((await post(bPath + '/soul', { ...first, text: '' })).status).toBe(200)
    expect(await (await app.request('/api/' + bPath + '/soul')).json()).toMatchObject({ text: '' })
    expect(otherPrompt).not.toContain('Coordinate this project')
    symlinkSync(join(a.cwd, '..', 'memory.md'), join(b.cwd, '..', 'memory.md'))
    expect((await app.request('/api/' + bPath + '/memory')).status).toBe(422)
    expect((await post(bPath + '/memory', { ...first, text: 'Replacement' })).status).toBe(422)
    const projectId = app.storage.getWorkspace(app.workspaceId)!.projectId
    const channel = app.storage.createChannel({ name: 'Team', projectId })
    app.storage.addMember(channel.id, alex.id)
    expect(await (await app.request('/api/' + aPath + '/channels')).json()).toEqual({
      items: [{ id: channel.id, name: 'Team', projectId }],
    })
    expect(await (await app.request('/api/' + bPath + '/channels')).json()).toEqual({ items: [] })
    expect((await post('logical-projects/' + p.logicalProjectId, { version: 1, archived: true }, 'PATCH')).ok).toBe(
      true,
    )
    const current = (await (await app.request('/api/' + path)).json()) as { revision: string }
    expect((await post(path, { ...current, text: 'Archived edit' })).ok).toBe(false)
  })

  it('persists a bot avatar independently of the name and rejects unknown presets', async () => {
    const input = { name: 'Scout', provider: 'fake', model: 'fake-1' }
    expect((await post('agents', { ...input, avatarId: 'unknown' })).status).toBe(400)
    const created = await post('agents', { ...input, avatarId: 'sprout' })
    expect(created.ok).toBe(true)
    const { agent } = (await created.json()) as { agent: { id: number; avatarId: string } }
    expect(agent.avatarId).toBe('sprout')
    const path = 'agents/' + agent.id
    expect((await post(path, { avatarId: 'wizard:stars' }, 'PUT')).ok).toBe(true)
    expect((await post(path, { name: 'Merlin' }, 'PUT')).ok).toBe(true)
    expect((await post(path, { avatarId: 'wizard:invalid' }, 'PUT')).status).toBe(400)
    expect((await post(path, { avatarId: 12 }, 'PUT')).status).toBe(400)
    expect(app.storage.getAgent(agent.id)).toMatchObject({ name: 'Merlin', avatarId: 'wizard:stars' })
    expect(await (await app.request('/api/agents')).json()).toMatchObject({
      agents: expect.arrayContaining([expect.objectContaining({ id: agent.id, avatarId: 'wizard:stars' })]),
    })
  })

  it('creates once, rolls back invalid links, protects the main chat and enforces edit versions', async () => {
    const input = project()
    const a = await create(input)
    expect(await create(input)).toEqual(a)
    expect((await post('logical-projects', { ...input, name: 'Other' })).status).toBe(409)
    expect(
      (
        await post('logical-projects', {
          ...project(),
          repositories: [{ kind: 'repository', nodeId: 'studio', id: 999 }],
        })
      ).status,
    ).toBe(404)
    expect(app.storage.listChatEntries()).toHaveLength(1)
    const path = 'logical-projects/' + a.logicalProjectId
    expect((await post(path, { version: 1, name: 'Beta' }, 'PATCH')).status).toBe(200)
    expect((await post(path, { version: 1, name: 'Late' }, 'PATCH')).status).toBe(409)
    expect((await app.request('/api/chat-history/' + a.coordinatorRef.chatId, { method: 'DELETE' })).status).toBe(409)
    const opened: OpenCoordinator = await (await post('coordinators/open', { owner: a.coordinatorRef.owner })).json()
    expect(opened).toMatchObject({ cwd: join(home, 'logical-projects', a.logicalProjectId, 'workspace'), git: false })
    await say(a.coordinatorRef.chatId, 'start')
    const options = getSessionManager().get(a.coordinatorRef.chatId)!.params
    expect(options.cwd).toBe(join(home, 'logical-projects', a.logicalProjectId, 'workspace'))
    expect(options.instructions).toContain(input.instructions)
  })

  it('records the archive time once, keeps it on later edits and clears it on restore', async () => {
    const p = await create()
    const path = 'logical-projects/' + p.logicalProjectId
    const archivedAt = () =>
      app.storage
        .getDatabase()
        .prepare('SELECT archived_at FROM logical_projects WHERE id=?')
        .pluck()
        .get(p.logicalProjectId) as number | null
    const patch = async (version: number, input: object) => {
      const res = await post(path, { version, ...input }, 'PATCH')
      expect(res.status).toBe(200)
    }
    await patch(1, { name: 'Renamed' })
    expect(archivedAt()).toBeNull()
    await patch(2, { archived: true })
    const first = archivedAt()
    expect(first).toEqual(expect.any(Number))
    await new Promise((resolve) => setTimeout(resolve, 5))
    await patch(3, { instructions: 'Edited while archived' })
    await patch(4, { archived: true })
    expect(archivedAt()).toBe(first)
    await patch(5, { archived: false })
    expect(archivedAt()).toBeNull()
  })

  it('opens a Bot side session without forking or resuming the personal assistant', async () => {
    const bot = app.storage.createAgent({ name: 'Sam', provider: 'fake', model: 'fake-1' })
    const parentChatId = app.storage.coordinators.openBot(bot.id)
    await say(parentChatId, 'private')
    app.storage.updateChatSessionId(parentChatId, 'private-provider-session')
    const response = await post('chat-history/side', { parentChatId })
    expect(response.status).toBe(200)
    const { chatId }: { chatId: number } = await response.json()
    app.storage.updateChatSessionId(chatId, 'old-fork-of-private-session')
    await say(chatId, 'side question')
    const { params } = getSessionManager().get(chatId)!
    expect(params.fork).toBeUndefined()
    expect(params.resume).toBeUndefined()
    expect(params.instructions ?? '').not.toMatch(/personal assistant|NO_REPLY|bot_schedule_save/)
  })

  it('runs a side chat in the coordinator directory even with a different workspace selected', async () => {
    const main = await create()
    const response = await post('chat-history/side', { parentChatId: main.coordinatorRef.chatId })
    const side: { chatId: number } = await response.json()
    expect(response.status).toBe(200)
    await say(side.chatId, 'side question', app.workspaceId)
    expect(getSessionManager().get(side.chatId)?.params.cwd).toBe(
      join(home, 'logical-projects', main.logicalProjectId, 'workspace'),
    )
    expect(app.storage.coordinators.owner(side.chatId)).toBeFalsy()
  })

  it('retains history and repository links in a dedicated project folder on upgrade', async () => {
    const id = app.storage.createChat({
      tp: 'chat',
      ...provider,
      title: 'existing',
      workspaceId: app.workspaceId,
      updatedAt: Date.now(),
    })
    await say(id, 'before', app.workspaceId)
    const before = app.storage.getChatEntry(id)?.messages
    const a = await create()
    const b = await create()
    const path = (p: LogicalProject) => 'logical-projects/' + p.logicalProjectId + '/links'
    const input = { target: { kind: 'chat', id, nodeId: 'studio' }, linkId: randomUUID() }
    const link: ProjectLink = await (await post(path(a), input)).json()
    expect(link.origin).toBe('manual')
    expect((await post(path(b), { ...input, linkId: randomUUID() })).status).toBe(409)
    const promote = () =>
      post('logical-projects/from-chat', { name: 'Upgrade', logicalProjectId: randomUUID(), chatId: id })
    expect((await promote()).status).toBe(409)
    expect((await app.request('/api/' + path(a) + '/' + link.linkId, { method: 'DELETE' })).status).toBe(204)
    beginChatTurn(id, 'busy')
    try {
      expect((await promote()).status).toBe(409)
    } finally {
      emitChatTurnFinished({ chatId: id, turnId: 'busy', status: 'completed' })
    }
    const upgraded: LogicalProject = await (await promote()).json()
    expect(upgraded.coordinatorRef.chatId).toBe(id)
    expect(upgraded.workspaceId).toBeUndefined()
    const opened = await post('coordinators/open', { owner: upgraded.coordinatorRef.owner })
    const root = join(home, 'logical-projects', upgraded.logicalProjectId, 'workspace')
    expect(await opened.json()).toMatchObject({ cwd: root })
    expect(app.storage.getChatEntry(id)?.messages).toEqual(before)
    expect(upgraded.links[0].target.kind).toBe('repository')
    await say(id, 'after')
    expect(getSessionManager().get(id)?.params.instructions).toContain('Upgrade')
    expect(getSessionManager().get(id)?.params.cwd).toBe(root)
    expect((await post(path(b), input)).status).toBe(409)
  })

  it('keeps bot data out of project threads, delivers the result and deduplicates dispatch', async () => {
    const bot = app.storage.createAgent({
      name: 'Alex',
      provider: 'fake',
      model: 'fake-1',
      instructions: 'Look for regressions.',
    })
    const open = async (): Promise<OpenCoordinator> =>
      (await post('coordinators/open', { owner: { kind: 'bot', botId: bot.id } })).json()
    const { ref, cwd } = await open()
    expect(cwd).toBe(join(home, 'bots', String(bot.id), 'workspace'))
    expect((await open()).ref).toEqual(ref)
    writeFileSync(join(cwd, '..', 'memory.md'), '- [Preferences](user_preferences.md) — Private preferences\n')
    await post('coordinators/open', { owner: ref.owner, locale: 'zh-CN' })
    await say(ref.chatId, 'private')
    const homePrompt = getSessionManager().get(ref.chatId)?.params.instructions
    expect(homePrompt).toContain("user's personal assistant")
    expect(homePrompt).toContain('Simplified Chinese')
    expect(buildAgentSystemPrompt(bot)).not.toMatch(/personal assistant|Private preferences|NO_REPLY|bot_schedule_save/)
    expect(getSessionManager().get(ref.chatId)?.params.cwd).toBe(join(home, 'bots', String(bot.id), 'workspace'))
    const p = await create()
    const { nodeId, chatId } = p.coordinatorRef
    const path = 'coordinators/' + chatId + '/dispatch'
    const input = {
      operationId: randomUUID(),
      worktree: 'shared',
      prompt: 'test release',
      place: { kind: 'workspace', nodeId, workspaceId: app.workspaceId },
      assignee: { kind: 'provider', ...provider },
    }
    expect((await post(path, input)).status).toBe(403)
    const links = 'logical-projects/' + p.logicalProjectId + '/links'
    const target = { kind: 'repository', id: app.storage.getWorkspace(app.workspaceId)!.projectId, nodeId }
    expect((await post(links, { linkId: randomUUID(), target })).status).toBe(200)
    expect((await post(links, { linkId: randomUUID(), target: { kind: 'bot', id: bot.id, nodeId } })).status).toBe(422)
    expect((await post(path, { ...input, assignee: { kind: 'bot', nodeId, botId: bot.id } })).status).toBe(403)
    const receipt: DispatchReceipt = await (await post(path, input)).json()
    expect(receipt.state, JSON.stringify(receipt)).toBe('accepted')
    const child = receipt.chat!.chatId
    expect(child).not.toBe(ref.chatId)
    expect(getSessionManager().get(child)?.params.instructions).not.toMatch(
      /personal assistant|NO_REPLY|bot_schedule_save|Simplified Chinese/,
    )
    expect(await (await post(path, input)).json()).toEqual(receipt)
    expect((await post(path, { ...input, prompt: 'different' })).status).toBe(409)
    await vi.waitFor(
      () =>
        expect(app.storage.getChatEntry(chatId)?.messages).toMatchObject([
          { role: 'assistant', metadata: { coordinatorReport: true, coordinatorOperationIds: [expect.any(String)] } },
        ]),
      { timeout: 5000 },
    )
    expect(app.storage.getChatEntry(ref.chatId)?.messages).toHaveLength(2)
    expect(getSessionManager().get(child)?.params.cwd).toBe(app.workspaceCwd)
    expect(getSessionManager().get(child)?.params.instructions).not.toContain(bot.instructions)
    expect(getSessionManager().get(child)?.params.instructions).not.toContain('Private preferences')
    expect(getSessionManager().get(child)?.params.instructions).not.toContain('bot_day_note')
    const work = async (parent: number) => (await app.request('/api/coordinators/' + parent + '/work')).json()
    expect(await work(chatId)).toMatchObject({ items: [{ chat: { chatId: child }, state: 'completed' }] })
    expect(await work(ref.chatId)).toMatchObject({ items: [] })
    expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(1)
    expect(JSON.stringify(app.storage.getChatEntry(child)?.messages)).not.toContain('private')
    const link = app.storage.coordinators
      .get(nodeId, p.logicalProjectId)
      .links.find((item) => item.origin === 'dispatched')!
    expect((await app.request('/api/' + links + '/' + link.linkId, { method: 'DELETE' })).status).toBe(409)
    expect(isChatTurnBusy(child)).toBe(false)
    const follow = {
      action: 'send',
      operationId: randomUUID(),
      text: 'follow up',
      target: receipt.chat,
      linkId: link.linkId,
    }
    expect((await post('coordinators/' + ref.chatId + '/actions', { ...follow, linkId: undefined })).status).toBe(403)
    expect(
      (await post('coordinators/' + chatId + '/actions', { ...follow, operationId: input.operationId })).status,
    ).toBe(409)
    expect(await (await post('coordinators/' + chatId + '/actions', follow)).json()).toMatchObject({
      state: 'accepted',
    })
    await vi.waitFor(() => expect(isChatTurnBusy(child)).toBe(false))
    expect(JSON.stringify(app.storage.getChatEntry(child)?.messages)).toContain('follow up')
    expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(1)
  })

  it('hides legacy bots and dispatches a named agent from the project MCP without a repository', async () => {
    const p = await create()
    const { chatId, nodeId } = p.coordinatorRef
    const bot = app.storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1' })
    app.storage.coordinators.link(nodeId, p.logicalProjectId, { nodeId, id: bot.id, kind: 'bot' }, randomUUID())
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    const server = buildExternalAgentMcpServer(['fake'], chatId, app.storage)
    const client = new Client({ name: 'test-project', version: '1' })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('list_bots')
      const linked = await manual(p)
      const handle = 'linked-' + linked.link.linkId
      const send = () =>
        client.callTool({ name: 'external_agent_send', arguments: { agent_id: handle, prompt: 'check' } })
      expect(JSON.stringify(await client.callTool({ name: 'external_agent_list', arguments: {} }))).toContain(handle)
      expect((await send()).isError).not.toBe(true)
      await vi.waitFor(() => expect(isChatTurnBusy(linked.chatId)).toBe(false))
      await linked.unlink()
      expect((await send()).isError).toBe(true)
      const args = {
        agent_type: 'fake',
        model: 'fake-1',
        selection_confirmed: true,
        description: 'Review',
        prompt: 'check the plan',
      }
      expect(
        (
          await client.callTool({
            name: 'external_agent_run',
            arguments: {
              bot_id: bot.id,
              description: args.description,
              prompt: args.prompt,
            },
          })
        ).isError,
      ).toBe(true)
      const call = () => client.callTool({ name: 'external_agent_run', arguments: args })
      // The model's flag alone cannot authorize delegation. No bound approval stream => cancel.
      expect((await call()).isError).toBe(true)
      expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(0)
      beginChatTurn(chatId, 'explicit', { userText: 'Use Fake fake-1 to review' })
      const result = await call().finally(() =>
        emitChatTurnFinished({ chatId, turnId: 'explicit', status: 'completed' }),
      )
      expect(result.isError, JSON.stringify(result)).not.toBe(true)
      const rows = app.storage.listChatEntries({ tp: 'subagent' })
      expect(rows).toHaveLength(1)
      expect(getSessionManager().get(rows[0].id)?.params.cwd).toBe(
        join(home, 'logical-projects', p.logicalProjectId, 'workspace'),
      )
      await vi.waitFor(() => expect(isChatTurnBusy(rows[0].id)).toBe(false))
    } finally {
      await client.close()
    }
  })

  it('follows up in the original chat only once and revokes old membership on unlink', async () => {
    const p = await create()
    const { parent, chatId, send, links, link, actions, unlink } = await manual(p)
    expect((await post(actions, { ...send, target: { chatId, nodeId: 'another' } })).status).toBe(422)
    expect((await post(actions, { ...send, linkId: undefined })).status).toBe(403)
    const result = await (await post(actions, send)).json()
    expect(result).toMatchObject({ state: 'accepted', delivery: 'started', chat: send.target })
    await vi.waitFor(() => expect(isChatTurnBusy(chatId)).toBe(false))
    expect(getSessionManager().get(chatId)?.params.cwd).toBe(app.workspaceCwd)
    expect(app.storage.getChatMeta(chatId)?.metadata?.externalAgent).toBeUndefined()
    expect((await post(actions, { ...send, text: 'changed' })).status).toBe(409)
    expect(await (await app.request('/api/coordinators/' + parent + '/operations/' + send.operationId)).json()).toEqual(
      result,
    )
    expect((await unlink()).status).toBe(204)
    expect((await post(links, link)).status).toBe(409)
    expect((await post(links, { ...link, linkId: randomUUID() })).status).toBe(200)
    expect((await post(actions, { ...send, operationId: randomUUID() })).status).toBe(403)
    expect(await (await post(actions, send)).json()).toEqual(result)
    expect(JSON.stringify(app.storage.getChatEntry(chatId)?.messages).match(/check once/g)).toHaveLength(1)
  })

  it('rechecks membership after waiting for admission and deduplicates concurrent requests', async () => {
    const { parent, chatId, actions, send, unlink } = await manual(await create())
    beginChatTurn(chatId, 'startup')
    const pending = post(actions, send)
    try {
      await vi.waitFor(() =>
        expect(app.storage.coordinators.operation('studio', parent, send.operationId)?.state).toBe('pending'),
      )
      expect(await (await post(actions, send)).json()).toMatchObject({ state: 'pending' })
      await unlink()
    } finally {
      emitChatTurnFinished({ chatId, turnId: 'startup', status: 'completed' })
    }
    expect(await (await pending).json()).toMatchObject({ state: 'failed', code: 'invalid_link' })
    expect(app.storage.getChatEntry(chatId)?.messages).toHaveLength(0)
  })

  it('requires the live turn for stop and never aborts the next turn on retry', async () => {
    const { chatId, actions, link, target } = await manual(await create())
    const stop = { operationId: randomUUID(), target, linkId: link.linkId, action: 'stop', expectedTurnId: 'current' }
    const abort = vi.fn()
    const unregister = registerChatTurnAbort(chatId, abort)
    beginChatTurn(chatId, 'current')
    try {
      expect((await post(actions, { ...stop, expectedTurnId: undefined })).status).toBe(400)
      expect((await post(actions, { ...stop, expectedTurnId: 'old' })).status).toBe(409)
      expect(abort).not.toHaveBeenCalled()
      const receipt = await (await post(actions, stop)).json()
      expect(receipt).toMatchObject({ state: 'accepted', delivery: 'stopped' })
      emitChatTurnFinished({ chatId, turnId: 'current', status: 'cancelled' })
      beginChatTurn(chatId, 'next')
      expect(await (await post(actions, stop)).json()).toEqual(receipt)
      expect((await post(actions, { ...stop, operationId: randomUUID() })).status).toBe(409)
      expect(abort).toHaveBeenCalledOnce()
    } finally {
      unregister()
      for (const turnId of ['current', 'next']) emitChatTurnFinished({ chatId, turnId, status: 'cancelled' })
    }
  })

  it('stops a legacy bot thread in its original workspace and refreshes both the Project and Bot views', async () => {
    const p = await create()
    const { chatId: parent, nodeId } = p.coordinatorRef
    const bot = app.storage.createAgent({ name: 'Reviewer', provider: 'fake', model: 'fake-1' })
    const botChat = app.storage.coordinators.openBot(bot.id)
    app.storage.coordinators.link(nodeId, p.logicalProjectId, { nodeId, kind: 'bot', id: bot.id }, randomUUID())
    let running = false
    registerFakeScript('slow-thread', async function* ({ delay, session }) {
      yield { type: 'start' }
      if (session.userMessage === 'slow') {
        running = true
        await delay(30_000)
      }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const response = await app.request('/api/events?ch=coordinators')
    const reader = response.body!.getReader()
    try {
      const root = 'coordinators/' + parent
      // New projects cannot dispatch to bots. A thread created before that change remains usable.
      const { chatId, agentId } = allocateExternalChat(app.storage, {
        providerId: provider.providerId,
        modelId: provider.model,
        binding: {
          parentChatId: parent,
          rootCoordinatorChatId: parent,
          operationId: randomUUID(),
          botId: bot.id,
          model: provider.model,
          description: 'Review',
        },
      })
      app.storage.coordinators.link(
        nodeId,
        p.logicalProjectId,
        { nodeId, kind: 'chat', id: chatId },
        randomUUID(),
        'dispatched',
      )
      const target = { nodeId, chatId }
      const started = await externalAgent.startExternalChat(parent, chatId, agentId, 'slow')
      await vi.waitFor(() => expect(running).toBe(true))
      expect(coordinatorInbox(app.storage.coordinators)?.source(target.chatId)?.executor).toEqual({
        kind: 'bot',
        id: bot.id,
        name: 'Reviewer',
      })
      const work = async (chatId: number) =>
        (await (await app.request('/api/coordinators/' + chatId + '/work')).json()).items[0]
      const item = await work(parent)
      expect(item).toMatchObject({ state: 'working', allowed: ['inspect', 'send', 'stop'], turnId: started.turn_id })
      expect(await work(botChat)).toMatchObject({ state: 'working', allowed: ['inspect'] })
      const stop = {
        operationId: randomUUID(),
        target,
        linkId: item.linkId,
        action: 'stop',
        expectedTurnId: item.turnId,
      }
      expect(await (await post(root + '/actions', stop)).json()).toMatchObject({
        state: 'accepted',
        delivery: 'stopped',
      })
      await vi.waitFor(async () =>
        expect(await work(parent)).toMatchObject({ state: 'cancelled', allowed: ['inspect', 'send'] }),
      )
      expect(await work(botChat)).toMatchObject({ state: 'cancelled', allowed: ['inspect'] })
      let frames = ''
      for (const id of [parent, botChat]) {
        const event = JSON.stringify({ type: 'work-changed', coordinatorChatId: id })
        while (!frames.includes(event)) frames += new TextDecoder().decode((await reader.read()).value)
      }
      expect(frames).not.toContain('slow')
    } finally {
      await reader.cancel()
    }
  })

  it('never replays uncertain sends and prevents operations on managed conversations', async () => {
    const { parent, chatId, actions, send } = await manual(await create())
    const store = app.storage.coordinators
    store.claim('studio', parent, send)
    store.recoverOperations()
    expect(await (await post(actions, send)).json()).toMatchObject({ state: 'uncertain', chat: send.target })
    const agent = app.storage.createAgent({ name: 'Sam', provider: 'fake', model: 'fake-1' })
    app.storage
      .getDatabase()
      .prepare("UPDATE chats SET actor_agent_id=?, scope_kind='app',scope_key='7',scope_data='{}' WHERE id=?")
      .run(agent.id, chatId)
    expect((await post(actions, { ...send, operationId: randomUUID() })).status).toBe(403)
    expect(await (await app.request('/api/coordinators/' + parent + '/work')).json()).toMatchObject({
      items: [{ allowed: ['inspect'] }],
    })
    expect(app.storage.getChatEntry(chatId)?.messages).toHaveLength(0)
  })

  it('streams targeted invalidations for membership, live turns and approvals without copying their contents', async () => {
    const response = await app.request('/api/events?ch=coordinators')
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const read = async () => new TextDecoder().decode((await reader.read()).value)
    try {
      expect(await read()).toContain(': ready')
      const p = await create()
      expect(await read()).toContain('project-changed')
      const { parent, chatId, actions, send } = await manual(p)
      expect(await read()).toContain('links-changed')
      const work = JSON.stringify({ ch: 'coordinators', data: { type: 'work-changed', coordinatorChatId: parent } })
      beginChatTurn(chatId, 'active')
      try {
        expect((await read()).trim()).toBe('data: ' + work)
        observePendingInputPart(
          chatId,
          { type: 'tool-approval-request', approvalId: 'private' } as Parameters<typeof observePendingInputPart>[1],
          { userFacing: true },
        )
        expect((await read()).trim()).toBe('data: ' + work)
        expect((await post(actions, send)).status).toBe(403)
        expect(await (await app.request('/api/coordinators/' + parent + '/work')).json()).toMatchObject({
          items: [{ state: 'needs_input', turnId: 'active', allowed: ['inspect', 'stop'] }],
        })
      } finally {
        clearPendingApprovals(chatId)
        emitChatTurnFinished({ chatId, turnId: 'active', status: 'completed' })
      }
    } finally {
      await reader.cancel()
    }
  })

  it('keeps channel folders separate and resumes shared, empty and Git thread directories', async () => {
    const storage = app.storage
    const bot = storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1' })
    const projectId = storage.getWorkspace(app.workspaceId)!.projectId
    const linked = storage.createChannel({ name: 'team', projectId })
    const standalone = storage.createChannel({ name: 'team' })
    const folder = join(home, 'bots', String(bot.id))
    const postMessage = (channelId: number) =>
      storage.createMessage({ channelId, senderType: 'human', senderName: 'Me', content: 'Check the report' })
    const check = async (id: number, cwd: string) => {
      await vi.waitFor(
        () => {
          expect(storage.getScopedChat(id)?.firstStartedAt).toBeTruthy()
          expect(isChatTurnBusy(id)).toBe(false)
        },
        { timeout: 5000 },
      )
      const params = getSessionManager().get(id)!.params
      expect(params.cwd).toBe(cwd)
      expect(params.instructions).not.toContain('.agent-memory')
      expect(existsSync(cwd)).toBe(true)
    }
    for (const channel of [linked, standalone]) {
      storage.addMember(channel.id, bot.id)
      const root = postMessage(channel.id)
      await routeMessageToAgents(channel.id, root)
      const session = storage.findScopedChat('app', String(channel.id), bot.id)!
      expect(session.workspaceId).toBeNull()
      const cwd = join(folder, 'channel-' + channel.id)
      await check(session.id, cwd)
      const service = new WorkspaceChatService(storage, channel.projectId, channel.id)
      const input = { agentId: bot.id, message: toShortId(root.id), brief: 'Review' }
      if (!channel.projectId) {
        await expect(service.openThread({ ...input, worktree: 'new' })).rejects.toThrow('linked')
        expect(storage.getThread(root.id)).toBeNull()
      }
      await service.openThread(input)
      await check(storage.findScopedChat('thread', String(root.id), bot.id)!.id, cwd)
      const other = postMessage(channel.id)
      await service.openThread({ ...input, message: toShortId(other.id), directory: 'new' })
      const own = storage.findScopedChat('thread', String(other.id), bot.id)!
      await check(own.id, join(folder, 'thread-' + other.id))
      await wakeUpChatForRecovery(own.id)
      await check(own.id, join(folder, 'thread-' + other.id))
    }
    expect(storage.listWorkspaces(projectId)).toHaveLength(1)
    vi.stubEnv('OPERON_WORKTREES_DIR', join(home, 'worktrees'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: app.workspaceCwd, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'main')
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    )
    writeFileSync(join(app.workspaceCwd, 'private.txt'), 'uncommitted')
    const message = postMessage(linked.id)
    const service = new WorkspaceChatService(storage, projectId, linked.id)
    const args = { agentId: bot.id, message: toShortId(message.id), brief: 'Fix', worktree: 'new' as const }
    await expect(service.openThread({ ...args, directory: 'new' })).rejects.toThrow('Choose')
    await expect(service.openThread(args)).resolves.toMatchObject({
      status: 'opened',
      branch: 'operon/thread-' + message.id,
    })
    const thread = storage.findScopedChat('thread', String(message.id), bot.id)!
    const ws = storage.getWorkspace(thread.workspaceId!)!
    expect(ws.projectId).toBe(projectId)
    await check(thread.id, ws.worktreePath)
    expect(existsSync(join(ws.worktreePath, 'private.txt'))).toBe(false)
    await wakeUpChatForRecovery(thread.id)
    await check(thread.id, ws.worktreePath)
    await expect(service.openThread(args)).resolves.toMatchObject({ status: 'exists' })
    expect(storage.listWorkspaces(projectId)).toHaveLength(2)
  }, 30000)

  it('runs natural-language assignments in separate Git worktrees from the linked workspace', async () => {
    vi.stubEnv('OPERON_WORKTREES_DIR', join(home, 'worktrees'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: app.workspaceCwd, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'main')
    const commit = (subject: string) =>
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--allow-empty',
        '-qm',
        subject,
      )
    commit('base')
    git('switch', '-qc', 'current')
    commit('actual checkout')
    writeFileSync(join(app.workspaceCwd, 'local.txt'), 'private edit')
    const id = app.storage.getWorkspace(app.workspaceId)!.projectId
    const p = await create({ ...project(), repositories: [{ kind: 'repository', nodeId: 'studio', id }] })
    const { chatId } = p.coordinatorRef
    const store = app.storage.coordinators
    const run = { agent_type: 'fake', model: provider.model, prompt: 'check', description: '检查', worktree: 'new' }
    const call = (args: Record<string, unknown>) => coordinatorTool(store, chatId, 'external_agent_run', args, ['fake'])
    const workspaces = new Set<number>()
    for (const turn of ['first', 'second']) {
      beginChatTurn(chatId, turn, { userText: '让 Fake fake-1 在独立 worktree 检查' })
      try {
        await expect(call(run)).rejects.toMatchObject({ code: 'worktree_workspace_required' })
        const receipt = (await call({ ...run, workspace_id: app.workspaceId })) as DispatchReceipt
        expect(receipt.state).toBe('accepted')
        if (receipt.state !== 'accepted' || !receipt.workspaceId) throw new Error('Missing thread workspace')
        const ws = app.storage.getWorkspace(receipt.workspaceId)!
        expect(ws.id).not.toBe(app.workspaceId)
        expect(ws.originChatId).toBe(chatId)
        expect(git('-C', ws.worktreePath, 'rev-parse', 'HEAD')).toBe(git('rev-parse', 'current'))
        expect(git('-C', ws.worktreePath, 'status', '--porcelain')).toBe('')
        expect(git('-C', ws.worktreePath, 'branch', '--show-current')).toBe('thread-' + receipt.operationId)
        await vi.waitFor(() => expect(isChatTurnBusy(receipt.chat.chatId)).toBe(false))
        expect(getSessionManager().get(receipt.chat.chatId)?.params.cwd).toBe(ws.worktreePath)
        workspaces.add(ws.id)
      } finally {
        emitChatTurnFinished({ chatId, turnId: turn, status: 'completed' })
      }
    }
    expect(workspaces.size).toBe(2)
    expect(git('branch', '--show-current')).toBe('current')
    expect(git('status', '--porcelain')).toBe('?? local.txt')
  })

  it('undoes a new worktree only while no chat has it and keeps it after a start failure', async () => {
    vi.stubEnv('OPERON_WORKTREES_DIR', join(home, 'worktrees'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: app.workspaceCwd, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'main')
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    )
    const id = app.storage.getWorkspace(app.workspaceId)!.projectId
    const store = app.storage.coordinators
    // Bot-to-bot delegation still resolves the assignee's current settings at launch.
    const chatId = store.openBot(
      app.storage.createAgent({ name: 'Lead', provider: 'fake', model: 'fake-1', canDelegate: true }).id,
    )
    const bot = app.storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1' })
    const nodeId = 'studio'
    const service = new CoordinatorService(store, 'studio')
    const dispatch = () => (
      app.storage.updateAgent(bot.id, { model: 'fake-1' }),
      service.dispatch(chatId, {
        operationId: randomUUID(),
        prompt: 'check',
        worktree: 'new',
        place: { kind: 'workspace', nodeId, workspaceId: app.workspaceId },
        assignee: { kind: 'bot', nodeId, botId: bot.id },
      })
    )
    const threads = () => app.storage.listWorkspaces(id).filter((ws) => ws.id !== app.workspaceId)
    const branches = () => git('branch', '--list', 'thread-*')
    const real = workspaceProvision.provisionWorkspace
    let edit: ((ws: Workspace) => void) | undefined
    vi.spyOn(workspaceProvision, 'provisionWorkspace').mockImplementation(async (...args) => {
      const ws = await real(...args)
      edit?.(ws)
      // The assignee changes while the worktree is being made.
      app.storage.updateAgent(bot.id, { model: 'fake-2' })
      return ws
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const changed = await dispatch()
    expect(changed).toMatchObject({ state: 'failed', code: 'assignee_changed' })
    expect(threads()).toEqual([])
    expect(branches()).toBe('')
    expect(git('worktree', 'list').split('\n')).toHaveLength(1)

    // A worktree with someone's changes in it stays, with a diagnosable reason.
    edit = (ws) => writeFileSync(join(ws.worktreePath, 'notes.txt'), 'keep me')
    expect(await dispatch()).toMatchObject({ state: 'failed', code: 'assignee_changed' })
    expect(threads()).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('kept the worktree'),
      expect.objectContaining({ reason: 'has_changes' }),
    )
    edit = undefined

    // After a chat received it, a start failure is uncertain and the chat keeps the worktree.
    vi.mocked(workspaceProvision.provisionWorkspace).mockImplementation(real)
    const start = vi.spyOn(externalAgent, 'startExternalChat').mockRejectedValue(new Error('provider crashed'))
    const uncertain = await dispatch()
    expect(uncertain).toMatchObject({ state: 'uncertain', chat: { nodeId } })
    if (uncertain.state !== 'uncertain' || !uncertain.chat) throw new Error('Missing chat')
    const kept = app.storage.getChatMeta(uncertain.chat.chatId)!.workspaceId!
    expect(threads().map((ws) => ws.id)).toContain(kept)
    expect(existsSync(app.storage.getWorkspace(kept)!.worktreePath)).toBe(true)
    start.mockRestore()
  })

  it('starts named work during the user turn and verifies every unanswered row before settling the form', async () => {
    const project = await create({
      logicalProjectId: randomUUID(),
      name: 'Batch',
      ...provider,
      workspaceId: app.workspaceId,
    })
    const { chatId } = project.coordinatorRef
    const request = '让 Fake fake-1 修复，另外找人测试，整理文档'
    let result: unknown
    registerFakeScript('batch', async function* ({ session }) {
      yield { type: 'start' }
      if (session.userMessage === request)
        result = await coordinatorTool(
          app.storage.coordinators,
          chatId,
          'external_agent_run',
          {
            runs: [
              { description: '修复', prompt: 'fix this', agent_type: 'fake', model: provider.model },
              {
                description: '测试',
                prompt: 'test this',
                agent_type: 'fake',
                model: provider.model,
                selection_confirmed: true,
              },
              { description: '整理文档', prompt: 'write docs', directory: 'new' },
            ],
          },
          ['fake'],
        )
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const pending = say(chatId, request)
    await vi.waitFor(() => expect(listPendingApprovals(chatId)[0]?.toolName).toBe('dispatch_confirm'))
    const { approvalId, toolInput } = listPendingApprovals(chatId)[0]
    const form = toolInput as DispatchConfirmInput
    expect(form.runs.map((r) => r.description)).toEqual(['测试', '整理文档'])
    await vi.waitFor(() => expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(1))
    const answer = async (runs?: unknown[], parent = chatId) =>
      (
        await post('ai/permission-response', {
          id: approvalId,
          chatId: parent,
          outcome: runs ? { outcome: 'allow', updatedInput: { answers: { runs } } } : 'allow',
        })
      ).json()
    const skip = { operationId: form.runs[0].operationId, selected: false }
    const execute = { operationId: form.runs[1].operationId, selected: true, ...provider }
    try {
      expect(await answer()).toEqual({ success: false })
      expect(await answer([skip])).toEqual({ success: false })
      expect(await answer([skip, skip])).toEqual({ success: false })
      expect(await answer([skip, { ...execute, model: 'unknown' }])).toEqual({ success: false })
      expect(await answer([skip, { ...execute, prompt: 'edited' }])).toEqual({ success: false })
      expect(await answer([skip, execute], chatId + 1)).toEqual({ success: false })
      expect(listPendingApprovals(chatId)[0]?.approvalId).toBe(approvalId)
      expect(await answer([execute, skip])).toEqual({ success: true })
      expect(await answer([execute, skip])).toEqual({ success: false })
    } finally {
      await post('ai/permission-response', { id: approvalId, chatId, outcome: 'deny' })
      await pending
    }
    expect(result).toMatchObject({
      runs: [
        { state: 'accepted' },
        { state: 'skipped', operationId: skip.operationId },
        { state: 'accepted', operationId: execute.operationId },
      ],
    })
    const children = app.storage.listChatEntries({ tp: 'subagent' })
    expect(children).toHaveLength(2)
    expect(children.map((child) => child.workspaceId)).toEqual([null, null])
    const projectDir = join(home, 'logical-projects', project.logicalProjectId)
    for (const child of children) {
      const cwd = join(projectDir, child.title === '整理文档' ? 'chat-' + child.id : 'workspace')
      expect(getSessionManager().get(child.id)?.params.cwd).toBe(cwd)
    }
    await vi.waitFor(() => expect(children.every((child) => !isChatTurnBusy(child.id))).toBe(true))
  })

  it('does not treat an executor suggestion or a previous message as consent when no approval stream is attached', async () => {
    const p = await create()
    const { chatId } = p.coordinatorRef
    await say(chatId, 'Use Fake fake-1 to review')
    beginChatTurn(chatId, 'another', { userText: 'review this' })
    try {
      const receipt = await coordinatorTool(
        app.storage.coordinators,
        chatId,
        'external_agent_run',
        { description: 'Review', prompt: 'review', agent_type: 'fake', model: 'fake-1', selection_confirmed: true },
        ['fake'],
      )
      expect(receipt).toMatchObject({ state: 'cancelled' })
      expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(0)
    } finally {
      emitChatTurnFinished({ chatId, turnId: 'another', status: 'completed' })
    }
  })

  it('expires unresolved forms on restart, resumes only approved unclaimed rows and claims each once', async () => {
    const p = await create()
    const { chatId, nodeId } = p.coordinatorRef
    const store = app.storage.coordinators
    const service = new CoordinatorService(store, nodeId)
    const expired = randomUUID()
    const operationId = randomUUID()
    store.stageDispatch(nodeId, chatId, expired, { prompt: 'not approved' })
    store.stageDispatch(nodeId, chatId, operationId, { prompt: 'approved' })
    const approved = service.prepare(
      chatId,
      {
        operationId,
        prompt: 'approved',
        worktree: 'shared',
        assignee: { kind: 'provider', ...provider },
        place: { kind: 'root', nodeId, coordinatorChatId: chatId },
      },
      'Approved',
    )
    store.confirmDispatch(nodeId, chatId, operationId, approved)
    expect(store.recoverOperations()).toEqual([{ nodeId, parent: chatId, operationId }])
    expect(store.operation(nodeId, chatId, expired)).toMatchObject({ code: 'confirmation_expired' })
    const [first, second] = await Promise.all([
      service.startPrepared(chatId, operationId),
      service.startPrepared(chatId, operationId),
    ])
    expect(first.state).toBe('accepted')
    expect(second).toMatchObject({ code: 'already_claimed' })
    expect(store.recoverOperations()).toEqual([])
    if (first.state === 'accepted') await vi.waitFor(() => expect(isChatTurnBusy(first.chat.chatId)).toBe(false))
    expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(1)
  })

  it('limits dispatch to this machine, members and the original root, and rejects work on archived projects', async () => {
    const p = await create()
    const { chatId, nodeId } = p.coordinatorRef
    const bot = app.storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1' })
    const dispatch = (node: string, coordinatorChatId: number) =>
      post('coordinators/' + chatId + '/dispatch', {
        operationId: randomUUID(),
        prompt: 'hello',
        worktree: 'shared',
        place: { kind: 'root', nodeId: node, coordinatorChatId },
        assignee: { kind: 'bot', nodeId, botId: bot.id },
      })
    expect((await dispatch('other', chatId)).status).toBe(422)
    expect((await dispatch(nodeId, chatId + 1)).status).toBe(422)
    expect((await dispatch(nodeId, chatId)).status).toBe(403)
    expect((await post('logical-projects/' + p.logicalProjectId, { version: 1, archived: true }, 'PATCH')).status).toBe(
      200,
    )
    expect((await dispatch(nodeId, chatId)).status).toBe(409)
    expect((await app.request('/api/chat-history?tp=chat')).status).toBe(200)
    expect(await (await app.request('/api/chat-history?tp=chat')).json()).toEqual([])
    expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(0)
  })
})

describe('Coordinator result delivery', () => {
  it('delivers an external result to the linked chat, which reports its own reply to its project', async () => {
    const { parent, chatId } = await manual(await create())
    const child = allocateExternalChat(app.storage, {
      providerId: 'fake',
      workspaceId: app.workspaceId,
      binding: { parentChatId: chatId, model: 'fake-1', description: 'Review' },
    })
    await say(child.chatId, 'inspect', app.workspaceId)
    const store = app.storage.coordinators
    await vi.waitFor(() => expect(store.wakes.pending('studio', parent)).toBe(true))
    expect(store.db.prepare('SELECT policy,state FROM agent_inbox WHERE recipient_chat_id=?').all(chatId)).toEqual([
      { policy: 'interactive', state: 'done' },
    ])
    const row = store.db
      .prepare("SELECT payload FROM agent_inbox WHERE recipient_chat_id=? AND policy='background'")
      .pluck()
      .get(parent)
    expect(JSON.parse(String(row))).toMatchObject({ chatId, result: 'ack' })
  })

  it('batches independent threads after a busy turn, deduplicates and omits raw reports from history', async () => {
    const p = await create()
    const a = await manual(p)
    const b = await manual(p)
    const parent = a.parent
    const store = app.storage.coordinators
    const inbox = coordinatorInbox(store)!
    beginChatTurn(parent, 'planning')
    try {
      await Promise.all([say(a.chatId, 'alpha', app.workspaceId), say(b.chatId, 'beta', app.workspaceId)])
      expect(store.wakes.pending('studio', parent)).toBe(true)
      await inbox.drain(parent)
      expect(app.storage.getChatEntry(parent)?.messages).toEqual([])
    } finally {
      emitChatTurnFinished({ chatId: parent, turnId: 'planning', status: 'completed' })
    }
    const source = inbox.source(a.chatId)!
    inbox.record(source, 'extra', undefined, 'Failed to check build')
    inbox.record(source, 'extra', undefined, 'duplicate result')
    const prompts: string[] = []
    registerFakeScript('summary', async function* ({ session }) {
      prompts.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'reply' }
      yield { type: 'text-delta', id: 'reply', text: 'Summary' }
      yield { type: 'text-end', id: 'reply' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    await Promise.all([inbox.drain(parent), inbox.drain(parent)])
    await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('"executor":{"kind":"provider","providerId":"fake"}')
    expect(prompts[0]).toContain('Failed to check build')
    expect(prompts[0]).not.toContain('duplicate result')
    const history = store.storage.getChatEntry(parent)!.messages
    expect(history).toMatchObject([
      {
        role: 'assistant',
        metadata: {
          coordinatorReport: true,
          coordinatorOperationIds: [expect.any(String), expect.any(String), expect.any(String)],
        },
      },
    ])
    expect(JSON.stringify(history)).not.toContain('Failed to check build')
    inbox.record(source, 'extra', undefined, 'Failed to check build')
    expect(store.wakes.pending('studio', parent)).toBe(false)
  })

  it('attaches a waiting report to the next real user input without persisting the enriched prompt', async () => {
    const { parent, chatId } = await manual(await create())
    const inbox = coordinatorInbox(app.storage.coordinators)!
    inbox.record(inbox.source(chatId)!, 'ready', undefined, 'Worker halted')
    let modelInput = ''
    registerFakeScript('combined', async function* ({ session }) {
      modelInput = session.userMessage
      yield { type: 'start' }
      yield { type: 'text-start', id: 'reply' }
      yield { type: 'text-delta', id: 'reply', text: 'ack' }
      yield { type: 'text-end', id: 'reply' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    await say(parent, 'What is next?')
    expect(modelInput).toContain('Worker halted')
    expect(modelInput).toContain('What is next?')
    await inbox.drain(parent)
    const messages = app.storage.getChatEntry(parent)!.messages
    expect(messages).toMatchObject([
      { role: 'user', parts: [{ text: 'What is next?' }] },
      { role: 'assistant', metadata: { coordinatorOperationIds: [expect.any(String)] } },
    ])
    expect(JSON.stringify(messages)).not.toContain('Worker halted')
  })

  it('reports only live questions without copying prompts or answering an approval', async () => {
    const { parent, chatId } = await manual(await create())
    const inbox = coordinatorInbox(app.storage.coordinators)!
    const pending = (approvalId: string) =>
      observePendingInputPart(
        chatId,
        {
          type: 'tool-approval-request',
          approvalId,
        } as Parameters<typeof observePendingInputPart>[1],
        { userFacing: true, toolInput: { secret: 'raw question' } },
      )
    beginChatTurn(chatId, 'question')
    try {
      pending('permission')
      expect(inbox.claim(parent, 'no-notice', true)).toBeUndefined()
      pending('plan-approval-1')
      const batch = inbox.claim(parent, 'notice', true)!
      expect(batch.batch).toMatchObject([{ report: { status: 'needs_input' } }])
      expect(JSON.stringify(batch)).not.toContain('raw question')
      expect(listPendingApprovals(chatId)).toHaveLength(2)
      inbox.settle(batch, 'pending')
      clearPendingApprovals(chatId)
      expect(inbox.claim(parent, 'stale', true)).toBeUndefined()
    } finally {
      clearPendingApprovals(chatId)
      emitChatTurnFinished({ chatId, turnId: 'question', status: 'completed' })
    }
  })

  it('revokes queued reports on unlink, including after adding the same chat again', async () => {
    const { parent, chatId, links, link, unlink } = await manual(await create())
    const store = app.storage.coordinators
    const inbox = coordinatorInbox(store)!
    const old = inbox.source(chatId)!
    inbox.record(old, 'old-turn')
    await unlink()
    expect((await post(links, { ...link, linkId: randomUUID() })).status).toBe(200)
    inbox.record(old, 'late')
    await inbox.drain(parent)
    expect(store.wakes.pending('studio', parent)).toBe(false)
    expect(app.storage.getChatEntry(parent)?.messages).toEqual([])
  })

  it('restarts only pending reports, limits a batch to 20, and leaves ambiguous claims untouched', async () => {
    const { parent, chatId } = await manual(await create())
    const store = app.storage.coordinators
    const inbox = coordinatorInbox(store)!
    const source = inbox.source(chatId)!
    for (let i = 0; i < 22; i++) inbox.record(source, 'turn-' + i)
    const claimed = inbox.claim(parent, 'lost-request', true)!
    expect(claimed.batch).toHaveLength(20)
    inbox.settle(claimed, 'accepted')
    inbox.dispose()
    const busy = new CoordinatorInbox(store, 'studio', async () => {
      throw new ChatBusyError()
    })
    coordinatorLifecycle(store).setInbox(busy)
    busy.recover()
    await busy.drain(parent)
    expect(store.wakes.pending('studio', parent)).toBe(true)
    busy.dispose()
    coordinatorLifecycle(store).setInbox(new CoordinatorInbox(store, 'studio', runChatTurn))
    coordinatorInbox(store)!.recover()
    await coordinatorInbox(store)!.drain(parent)
    await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    expect(app.storage.getChatEntry(parent)?.messages).toMatchObject([
      {
        metadata: {
          coordinatorOperationIds: [expect.any(String), expect.any(String)],
        },
      },
    ])
    coordinatorInbox(store)!.recover()
    expect(store.wakes.pending('studio', parent)).toBe(false)
  })

  it('reopens the actual database, redelivers only pending outcomes and reconciles receipts without replay', async () => {
    const { parent, chatId } = await manual(await create())
    const store = app.storage.coordinators
    const source = coordinatorInbox(store)!.source(chatId)!
    coordinatorInbox(store)!.record(source, 'first')
    await coordinatorInbox(store)!.drain(parent)
    await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    const db = app.storage.getDatabase()
    // Simulate a persisted receipt with stale bookkeeping, a crash after claiming another
    // batch, and one child whose reply committed before its parent's next turn.
    db.prepare("UPDATE agent_inbox SET state='accepted' WHERE policy='background' AND state='done'").run()
    coordinatorInbox(store)!.record(source, 'second')
    const sending = coordinatorInbox(store)!.claim(parent, 'crash-window', true)!
    expect(sending.batch).toHaveLength(1)
    coordinatorInbox(store)!.sending(sending)
    await say(chatId, 'third', app.workspaceId)
    expect(store.wakes.pending('studio', parent)).toBe(true)
    const path = db.name
    await shutdown()
    app.storage.close()
    const reopened = new SqliteStorage(path)
    try {
      await createApp({ storage: reopened })
      const restored = reopened.coordinators
      const states = () =>
        reopened
          .getDatabase()
          .prepare("SELECT state FROM agent_inbox WHERE policy='background' ORDER BY state")
          .pluck()
          .all()
      expect(states()).toEqual(['done', 'pending', 'uncertain'])
      await coordinatorInbox(restored)!.drain(parent)
      await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
      expect(states()).toEqual(['done', 'done', 'uncertain'])
      expect(reopened.getChatEntry(parent)?.messages.map((m) => m.role)).toEqual(['assistant', 'assistant'])
      coordinatorInbox(restored)!.recover()
      expect(restored.wakes.pending('studio', parent)).toBe(false)
    } finally {
      await shutdown()
      reopened.close()
    }
  })

  it('keeps reports a failed or stopped user turn took for the next input without waking the parent', async () => {
    const p = await create()
    const a = await manual(p)
    const b = await manual(p)
    const { parent } = a
    const store = app.storage.coordinators
    const inbox = coordinatorInbox(store)!
    const deferred = () =>
      store.db
        .prepare(
          `SELECT count(*) FROM agent_inbox WHERE policy='background'
      AND state='pending' AND reason='deferred' AND recipient_chat_id=?`,
        )
        .pluck()
        .get(parent)
    const inputs: string[] = []
    const reply = (text: string) =>
      async function* ({ session }: { session: { userMessage: string } }) {
        inputs.push(session.userMessage)
        yield { type: 'start' as const }
        yield { type: 'text-start' as const, id: 'r' }
        yield { type: 'text-delta' as const, id: 'r', text }
        yield { type: 'text-end' as const, id: 'r' }
        yield {
          type: 'finish' as const,
          finishReason: 'stop' as const,
          totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        }
      }
    const send = async (text: string) => {
      const res = await post('ai/chat', {
        chatId: parent,
        ...provider,
        messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
      })
      await res.text()
      await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    }

    // A failed user turn keeps the report text and never wakes the parent itself.
    inbox.record(inbox.source(a.chatId)!, 'alpha-1', undefined, 'Alpha finished')
    registerFakeScript('fails', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'error', error: 'provider down' }
    })
    await send('first question')
    expect(inputs.at(-1)).toContain('Alpha finished')
    expect(deferred()).toBe(1)
    expect(store.wakes.pending('studio', parent)).toBe(false)
    inbox.resume(parent)
    emitChatTurnFinished({ chatId: parent, turnId: 'unrelated', status: 'completed' })
    await inbox.drain(parent)
    expect(inputs).toHaveLength(1)

    // Stop: the same batch, plus anything a timer or a turn end would offer, stays put.
    let release!: () => void
    registerFakeScript('stopped', async function* ({ session, signal }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      await new Promise<void>((resolve) => {
        release = resolve
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      yield { type: 'abort' }
    })
    const res = await post('ai/chat', {
      chatId: parent,
      ...provider,
      messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'second' }] }],
    })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(inputs.at(-1)).toContain('Alpha finished')
    expect(abortChat(parent)).toBe(true)
    await res.text()
    await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    expect(deferred()).toBe(1)
    inbox.recover()
    await inbox.drain(parent)
    expect(inputs).toHaveLength(2)

    // A new report still gets its own background turn, without the deferred one.
    registerFakeScript('summary', reply('Beta relayed'))
    inbox.record(inbox.source(b.chatId)!, 'beta-1', undefined, 'Beta finished')
    expect(store.wakes.pending('studio', parent)).toBe(true)
    await inbox.drain(parent)
    await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    expect(inputs.at(-1)).toContain('Beta finished')
    expect(inputs.at(-1)).not.toContain('Alpha finished')
    expect(deferred()).toBe(1)

    // The next real input takes it, once; a later input does not see it again.
    registerFakeScript('answer', reply('ack'))
    await send('third')
    expect(inputs.at(-1)).toContain('Alpha finished')
    expect(inputs.at(-1)).toContain('third')
    expect(deferred()).toBe(0)
    await send('fourth')
    expect(inputs.at(-1)).not.toContain('Alpha finished')
    expect(
      store.db
        .prepare(`SELECT state FROM agent_inbox WHERE policy='background' AND recipient_chat_id=? ORDER BY id`)
        .pluck()
        .all(parent),
    ).toEqual(['done', 'done'])
  })

  it('drops a deferred report whose link expired and defers an unsent user claim across restart', async () => {
    const { parent, chatId, unlink } = await manual(await create())
    const store = app.storage.coordinators
    const inbox = coordinatorInbox(store)!
    const source = inbox.source(chatId)!
    inbox.record(source, 'before-restart', undefined, 'Restart result')
    // A user turn claimed it and the app exited before sending.
    expect(inbox.claim(parent, 'user-request', false)?.batch).toHaveLength(1)
    inbox.record(source, 'background-claim', undefined, 'Background result')
    expect(inbox.claim(parent, 'coordinator-report-lost', true)?.batch).toHaveLength(1)
    const reasons = () =>
      store.db.prepare(`SELECT state, reason FROM agent_inbox WHERE policy='background' ORDER BY id`).all()
    expect(store.wakes.recover('studio', () => false)).toEqual([parent])
    expect(reasons()).toEqual([
      { state: 'pending', reason: 'deferred' },
      { state: 'pending', reason: null },
    ])
    // Only the background claim wakes the parent; the deferred one waits.
    const batch = inbox.claim(parent, 'coordinator-report-next', true)!
    expect(batch.batch.map((w) => w.report.result)).toEqual(['Background result'])
    inbox.settle(batch, 'done')
    expect(store.wakes.recover('studio', () => false)).toEqual([])
    await unlink()
    expect(inbox.claim(parent, 'later-user', false)).toBeUndefined()
    expect(reasons()).toEqual([
      { state: 'cancelled', reason: null },
      { state: 'done', reason: null },
    ])
  })

  it('acknowledges a silent outcome without leaving an empty message or replaying it', async () => {
    const { parent, chatId } = await manual(await create())
    const store = app.storage.coordinators
    const inbox = coordinatorInbox(store)!
    const source = inbox.source(chatId)!
    let calls = 0
    registerFakeScript('quiet', async function* () {
      calls++
      yield { type: 'start' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    inbox.record(source, 'quiet')
    await inbox.drain(parent)
    await vi.waitFor(() => expect(isChatTurnBusy(parent)).toBe(false))
    inbox.recover()
    inbox.record(source, 'quiet')
    await inbox.drain(parent)
    expect(calls).toBe(1)
    expect(app.storage.getChatEntry(parent)?.messages).toEqual([])
  })
})

describe('Coordinator session profiles', () => {
  it('creates a workspace only in the named linked repository and checks the link on every call', async () => {
    const repository = app.storage.getWorkspace(app.workspaceId)!.projectId
    const other = app.storage.createProject({ name: 'Other', rootPath: home })
    const p = await create({ ...project(), repositories: [{ nodeId: 'studio', kind: 'repository', id: repository }] })
    const parent = p.coordinatorRef.chatId
    const [host, peer] = InMemoryTransport.createLinkedPair()
    const server = buildExternalAgentMcpServer(['fake'], parent, app.storage)
    const client = new Client({ name: 'project-workspace', version: '1' })
    const provision = vi.spyOn(workspaceCreation, 'createRepositoryWorkspace').mockResolvedValue({
      workspace_id: 20,
      name: 'Review',
      branch: 'review',
      worktree_path: '/review',
    })
    await server.connect(host)
    await client.connect(peer)
    try {
      const tools = (await client.listTools()).tools.filter((t) => t.name === 'workspace_create')
      expect(tools).toHaveLength(1)
      expect(tools[0].inputSchema.required).toContain('repository_id')
      const run = (repository_id?: number) =>
        client.callTool({ name: 'workspace_create', arguments: { repository_id, name: 'Review' } })
      expect((await run()).isError).toBe(true)
      expect((await run(other.id)).isError).toBe(true)
      expect((await run(repository)).isError).not.toBe(true)
      expect(provision).toHaveBeenCalledWith(app.storage, parent, repository, { name: 'Review', base: undefined })
      await app.request('/api/logical-projects/' + p.logicalProjectId + '/links/' + p.links[0].linkId, {
        method: 'DELETE',
      })
      expect((await run(repository)).isError).toBe(true)
      expect(provision).toHaveBeenCalledTimes(1)
    } finally {
      provision.mockRestore()
      await client.close()
      await server.close()
    }
  })

  it('reuses a trusted profile, forgets a stale provider id and seeds only previous visible text', async () => {
    const p = await create()
    const id = p.coordinatorRef.chatId
    const manager = getSessionManager()
    const inputs: string[] = []
    registerFakeScript('observe-profiles', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    await say(id, 'Keep the release date')
    const first = manager.get(id)
    await say(id, 'Second request')
    expect(manager.get(id)).toBe(first)
    expect(inputs[1]).toBe('Second request')
    app.storage.updateChatSessionId(id, 'trusted')
    await manager.destroy(id, 'rebuild')
    await say(id, 'Resume')
    expect(manager.get(id)?.params.resume).toBe('trusted')
    expect(inputs[2]).toBe('Resume')
    await manager.destroy(id, 'rebuild')
    const path = 'coordinators/' + id + '/memory'
    const memory = await (await app.request('/api/' + path)).json()
    expect((await post(path, { ...memory, text: 'Only in the instructions' })).ok).toBe(true)
    await say(id, 'New request')
    // A changed memory index keeps the session: it resumes and is told once.
    expect(manager.get(id)?.params.resume).toBe('trusted')
    expect(app.storage.getChatMeta(id)?.sessionId).toBe('trusted')
    expect(inputs[3]).toContain('operon-context-update')
    expect(inputs[3]).toContain('Only in the instructions')
    expect(inputs[3]).not.toContain('Keep the release date')
    expect(inputs[3].match(/New request/g)).toHaveLength(1)
    await say(id, 'Follow-up')
    expect(inputs[4]).toBe('Follow-up')
    // Only a session that cannot continue starts over, seeded from previous visible text.
    const state = JSON.parse(app.storage.coordinators.sessionState(id)!)
    app.storage.coordinators.saveSessionState(id, JSON.stringify({ ...state, cwd: '/moved' }))
    await say(id, 'After a move')
    expect(manager.get(id)?.params.resume).toBeUndefined()
    expect(app.storage.getChatMeta(id)?.sessionId).toBeUndefined()
    expect(inputs[5]).toContain('Keep the release date')
    expect(inputs[5].match(/After a move/g)).toHaveLength(1)
    expect(JSON.stringify(app.storage.getChatEntry(id)?.messages)).not.toContain('Recent conversation for context')
  })

  it.each([null, 'legacy-hash'])(
    'keeps the original provider when switching before the first upgraded turn (%s)',
    async (state) => {
      const {
        coordinatorRef: { chatId },
      } = await create()
      app.storage.updateChatSessionId(chatId, 'old-session')
      if (state) app.storage.coordinators.saveSessionState(chatId, state)
      const change = (providerId: string) => post('ai/cc/dynamic-set', { chatId, providerId, modelId: 'different' })
      expect((await change('custom')).ok).toBe(true)
      const original = app.storage.coordinators.sessionState(chatId)!
      expect(JSON.parse(original)).toMatchObject({ provider: 'fake', model: 'fake-1' })
      expect((await change('fake')).ok).toBe(true)
      expect(app.storage.coordinators.sessionState(chatId)).toBe(original)
    },
  )

  it('resumes the old agent for one handoff note and shows it in the first new reply', async () => {
    const {
      coordinatorRef: { chatId },
    } = await create({ ...project(), providerId: 'custom', model: 'original' })
    app.storage.updateChatSessionId(chatId, 'original-session')
    const manager = getSessionManager()
    const standalone = manager.createStandaloneSession.bind(manager)
    const writer = vi
      .spyOn(manager, 'createStandaloneSession')
      .mockImplementation((_, params) => standalone('fake', params))
    try {
      expect((await post('ai/cc/dynamic-set', { chatId, providerId: 'fake', modelId: 'fake-1' })).ok).toBe(true)
      expect(writer).not.toHaveBeenCalled()
      await say(chatId, 'Continue')
      expect(writer).toHaveBeenCalledWith(
        'custom',
        expect.objectContaining({
          resume: 'original-session',
          model: 'original',
          interactive: false,
          mcpServers: {},
        }),
      )
      expect(app.storage.getChatEntry(chatId)!.messages.at(-1)!.parts).toContainEqual(
        expect.objectContaining({
          type: 'dynamic-tool',
          toolName: 'operon_handoff',
          output: expect.objectContaining({ note: 'ack' }),
        }),
      )
      await say(chatId, 'Next')
      expect(writer).toHaveBeenCalledOnce()
    } finally {
      writer.mockRestore()
    }
  })

  it('hands a scoped bot chat over instead of resuming its session on a new provider', async () => {
    const bot = app.storage.createAgent({ name: 'Relay', provider: 'custom', model: 'original' })
    const id = app.storage.ensureScopedChat({
      agentId: bot.id,
      scopeKind: 'telegram',
      scopeKey: '9',
      channelKind: 'dm',
      firstStartedAt: Date.now(),
    }).id
    // A chat from before scoped chats kept a state: only the row names its provider.
    app.storage.switchChatAgent(id, 'custom', 'original')
    app.storage.updateChatSessionId(id, 'original-session')
    expect(app.storage.coordinators.sessionState(id)).toBeNull()
    const manager = getSessionManager()
    const standalone = manager.createStandaloneSession.bind(manager)
    const writer = vi
      .spyOn(manager, 'createStandaloneSession')
      .mockImplementation((_, params) => standalone('fake', params))
    const turn = async (text: string) =>
      (
        await runChatTurn({
          chatId: id,
          providerId: 'fake',
          modelId: 'fake-1',
          workspaceId: app.workspaceId,
          messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
        })
      ).ended
    try {
      await turn('Continue')
      expect(writer).toHaveBeenCalledWith(
        'custom',
        expect.objectContaining({ resume: 'original-session', model: 'original' }),
      )
      expect(manager.get(id)?.params.resume).toBeUndefined()
      expect(app.storage.getChatEntry(id)!.messages.at(-1)!.parts).toContainEqual(
        expect.objectContaining({
          type: 'dynamic-tool',
          toolName: 'operon_handoff',
          output: expect.objectContaining({ note: 'ack' }),
        }),
      )
      expect(JSON.parse(app.storage.coordinators.sessionState(id)!).provider).toBe('fake')
      await turn('Next')
      expect(writer).toHaveBeenCalledOnce()
    } finally {
      writer.mockRestore()
    }
  })

  it('moves a project chat to another agent only when idle, and starts the new one from a handoff step', async () => {
    const p = await create()
    const id = p.coordinatorRef.chatId
    const inputs: string[] = []
    registerFakeScript('handoff', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    await say(id, 'Keep the release date')
    app.storage.updateChatSessionId(id, 'native-1')
    const set = (body: object) => post('ai/cc/dynamic-set', { chatId: id, ...body })
    expect((await set({ providerId: 'missing-agent' })).status).toBe(400)
    beginChatTurn(id, 'busy')
    try {
      expect((await set({ providerId: 'custom' })).status).toBe(409)
    } finally {
      emitChatTurnFinished({ chatId: id, turnId: 'busy', status: 'completed' })
    }
    await set({ thinkingLevel: 'high' })
    expect((await set({ providerId: 'custom', modelId: 'm1' })).ok).toBe(true)
    expect(app.storage.getChatMeta(id)).toMatchObject({ providerId: 'custom', model: 'm1', thinkingLevel: undefined })
    const bot = app.storage.coordinators.openBot(
      app.storage.createAgent({ name: 'Sam', provider: 'fake', model: 'fake-1' }).id,
    )
    expect((await post('ai/cc/dynamic-set', { chatId: bot, providerId: 'custom' })).status).toBe(409)
    // The new agent cannot run here, so put the chat back on the fake one with
    // a previous agent that cannot write a note: the step falls back to the
    // visible conversation.
    app.storage.switchChatAgent(id, 'fake', 'fake-1')
    const state = JSON.parse(app.storage.coordinators.sessionState(id)!)
    app.storage.coordinators.saveSessionState(id, JSON.stringify({ ...state, provider: 'gone' }))
    await say(id, 'Carry on')
    expect(getSessionManager().get(id)?.params.resume).toBeUndefined()
    expect(inputs.at(-1)).toContain('Keep the release date')
    expect(inputs.at(-1)?.match(/Carry on/g)).toHaveLength(1)
    const reply = app.storage.getChatEntry(id)!.messages.at(-1)!
    expect(reply.parts).toContainEqual(
      expect.objectContaining({
        type: 'dynamic-tool',
        toolName: 'operon_handoff',
        state: 'output-available',
        output: { from: 'gone', fallback: true },
      }),
    )
    expect(JSON.parse(app.storage.coordinators.sessionState(id)!).provider).toBe('fake')
    await say(id, 'Next')
    expect(inputs.at(-1)).toBe('Next')
  })

  it('keeps a running turn intact and applies project edits at the next idle boundary', async () => {
    const inputs: string[] = []
    registerFakeScript('idle-edits', async function* ({ session }) {
      inputs.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const p = await create()
    const id = p.coordinatorRef.chatId
    await say(id, 'First')
    // A real provider reports its session id on the first turn; the fake one does not.
    app.storage.updateChatSessionId(id, 'native-1')
    const existing = getSessionManager().get(id)
    beginChatTurn(id, 'in-flight')
    try {
      const change = await post('ai/cc/dynamic-set', { chatId: id, thinkingLevel: 'medium' })
      expect(await change.json()).toEqual({ success: true })
      expect(existing?.params.effort).not.toBe('medium')
      expect(
        (await post('logical-projects/' + p.logicalProjectId, { version: 1, instructions: 'Revised' }, 'PATCH')).ok,
      ).toBe(true)
      const response = await post('ai/chat', {
        chatId: id,
        messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Overlapping' }] }],
      })
      expect(response.status).toBe(409)
      expect(getSessionManager().get(id)).toBe(existing)
      expect(JSON.stringify(app.storage.getChatEntry(id)?.messages)).not.toContain('Overlapping')
    } finally {
      emitChatTurnFinished({ chatId: id, turnId: 'in-flight', status: 'completed' })
    }
    await say(id, 'Second')
    // The edit reaches the same session as a one-time update, not a rebuild.
    expect(inputs.at(-1)).toContain('Updated project instructions:\nRevised')
    expect(getSessionManager().get(id)?.params.effort).toBe('medium')
    await say(id, 'Third')
    expect(inputs.at(-1)).toBe('Third')
  })

  it('refreshes bot permissions and environment without trusting client-provided instructions or identity', async () => {
    const bot = app.storage.createAgent({ name: 'Pip', provider: 'fake', model: 'fake-1', canDelegate: true })
    const id = app.storage.coordinators.openBot(bot.id)
    await say(id, 'One')
    const original = getSessionManager().get(id)
    app.storage.updateChatSessionId(id, 'old-permissions')
    app.storage.updateAgent(bot.id, {
      canDelegate: false,
      instructions: 'Updated bot',
      env: [{ key: 'TEAM', value: 'QA', enabled: true }],
    })
    const res = await post('ai/chat', {
      chatId: id,
      modelId: 'untrusted',
      instructions: 'untrusted',
      env: { TEAM: 'untrusted' },
      workspaceId: app.workspaceId,
      agentContext: { projectId: 100 },
      messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Two' }] }],
    })
    expect(await res.text()).toContain('ack')
    const current = getSessionManager().get(id)!
    expect(current).not.toBe(original)
    expect(current.params).toMatchObject({
      model: 'fake-1',
      env: { TEAM: 'QA' },
      coordinationOnly: true,
      privateMemory: true,
    })
    // New tools and environment come with a new process; the conversation resumes.
    expect(current.params.resume).toBe('old-permissions')
    expect(current.params.instructions).toContain('Updated bot')
    expect(current.params.instructions).not.toContain('untrusted')
    expect(current.params.instructions).not.toContain('external_agent_run')
    expect(current.params.cwd).toBe(join(home, 'bots', String(bot.id), 'workspace'))
    expect(app.storage.getChatMeta(id)?.workspaceId).toBeUndefined()
  })

  it('keeps private conversations out of both normal and explicitly targeted global memory runs', async () => {
    const p = await create()
    const parent = p.coordinatorRef.chatId
    const bot = app.storage.createAgent({ name: 'Pip', provider: 'fake', model: 'fake-1' })
    const homeId = app.storage.coordinators.openBot(bot.id)
    const { chatId: side } = await (await post('chat-history/side', { parentChatId: parent })).json()
    const regular = app.storage.createChat({
      tp: 'chat',
      ...provider,
      title: 'Separate',
      workspaceId: app.workspaceId,
      updatedAt: Date.now(),
    })
    const dispatch = await post('coordinators/' + parent + '/dispatch', {
      operationId: randomUUID(),
      worktree: 'shared',
      prompt: 'Review',
      place: { kind: 'root', nodeId: 'studio', coordinatorChatId: parent },
      assignee: { kind: 'provider', ...provider },
    })
    const { chat } = await dispatch.json()
    const ids = [regular, parent, side, homeId, chat.chatId]
    for (const id of [regular, parent, side, homeId]) await say(id, 'Hello', app.workspaceId)
    const opts = { olderThanMs: 0, limit: 20 }
    expect(app.storage.listMemoryMaintenanceCandidates(opts).map((row) => row.chatId)).toEqual([regular])
    expect(app.storage.listMemoryMaintenanceCandidates({ ...opts, chatIds: ids }).map((row) => row.chatId)).toEqual([
      regular,
    ])
    expect(getSessionManager().get(regular)?.params.privateMemory).toBeUndefined()
    for (const id of ids.slice(1)) expect(getSessionManager().get(id)?.params.privateMemory).toBe(true)
  })
})
