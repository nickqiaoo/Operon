import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchConfirmInput } from '@shared/coordinators'

vi.mock('../local-identity.js', async (original) => ({
  ...(await original<typeof import('../local-identity.js')>()),
  selfNodeId: () => 'studio',
}))
vi.mock('../ai/providers.js', async (original) => ({
  ...(await original<typeof import('../ai/providers.js')>()),
  getProviders: () => [{ id: 'codex', label: 'Codex', logo: '', available: true }],
}))
vi.mock('../ai/provider-models-cache.js', async (original) => ({
  ...(await original<typeof import('../ai/provider-models-cache.js')>()),
  peekProviderModels: () => ({
    models: [{ modelId: 'gpt-6', name: 'GPT-6' }],
    configOptions: [],
    modes: ['requestApproval', 'approveForMe', 'plan'].map((id) => ({ id, name: id })),
  }),
}))
vi.mock('../agents/model-catalog.js', async (original) => ({
  ...(await original<typeof import('../agents/model-catalog.js')>()),
  agentModelCatalog: async () => [{ agentType: 'codex', models: [{ id: 'gpt-6' }], efforts: ['low', 'high'] }],
}))

import { SqliteStorage } from '../../storage/sqlite.js'
import type { Task } from '../../types/task.js'
import { beginChatTurn, emitChatTurnFinished } from '../ai/chat-turn-lifecycle.js'
import { attachHostApprovalStream, resetHostApprovalBroker, resolveHostApproval } from '../ai/host-approval-broker.js'
import { CoordinatorService } from './service.js'
import { coordinatorTool } from './tools.js'

const projectId = randomUUID()
const provider = { providerId: 'codex', model: 'gpt-6' }
let home: string
let storage: SqliteStorage
let parent: number
let repository: number
let card: Task
const run = (args: Record<string, unknown>) =>
  coordinatorTool(storage.coordinators, parent, 'external_agent_run', args, ['codex'])
const create = (input: Record<string, unknown>) =>
  storage.coordinators.createTask(
    'studio',
    projectId,
    { operationId: randomUUID(), repositoryId: repository, title: 'API', ...input },
    'agent',
  )
const start = (userText: string) => beginChatTurn(parent, 'current', { userText })
/** Answers the form as the person would, and keeps what it showed. */
const person = (answer: (form: DispatchConfirmInput) => object[]) => {
  const shown: DispatchConfirmInput[] = []
  attachHostApprovalStream(parent, (part) => {
    if (part.type !== 'tool-approval-request') return
    const form = part.toolCall.input as DispatchConfirmInput
    shown.push(form)
    setTimeout(() =>
      resolveHostApproval(parent, part.approvalId, {
        type: 'allow',
        updatedInput: { answers: { runs: answer(form) } },
      }),
    )
  })
  return shown
}
const choose = (form: DispatchConfirmInput, choice: object) =>
  form.runs.map(({ operationId }) => ({ operationId, selected: true, ...choice }))

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dispatch-task-'))
  vi.stubEnv('OPERON_HOME', home)
  storage = new SqliteStorage(':memory:')
  const store = storage.coordinators
  parent = store.create('studio', { logicalProjectId: projectId, name: 'Shop', ...provider }).coordinatorRef.chatId
  repository = storage.createProject({ name: 'shop', rootPath: join(home, 'repo') }).id
  storage.createWorkspace(repository, { name: 'main', branchName: 'main', worktreePath: home })
  store.link('studio', projectId, { nodeId: 'studio', kind: 'repository', id: repository }, randomUUID())
  card = storage.taskGet(create({ title: 'Checkout' }).taskId)!
  vi.spyOn(CoordinatorService.prototype, 'startPrepared').mockImplementation(async function (
    this: CoordinatorService,
    chatId,
    operationId,
  ) {
    this.store.takeDispatch('studio', chatId, operationId)
    return { state: 'accepted', operationId, chat: { nodeId: 'studio', chatId: 55 }, requestId: 'started' }
  })
})
afterEach(() => {
  resetHostApprovalBroker()
  emitChatTurnFinished({ chatId: parent, turnId: 'current', status: 'completed' })
  vi.restoreAllMocks()
  storage.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('dispatching a card from the project chat', () => {
  it('always asks who runs it, with what the user named filled in', async () => {
    start('用 codex gpt-6 做 Checkout')
    const shown = person((form) => choose(form, provider))
    expect(await run({ task_id: card.id, agent_type: 'codex', model: 'gpt-6', worktree: 'new' })).toMatchObject({
      state: 'accepted',
      chat_id: 55,
    })
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({
      bots: [],
      runs: [
        {
          task: { id: card.id, number: card.number, title: 'Checkout' },
          workspace: 'shop',
          worktree: 'new',
          locked: {},
          suggested: provider,
        },
      ],
    })
  })

  it('lets the person pick another effort than the one suggested, and starts nothing when they cancel', async () => {
    start('Do it')
    const claimed: unknown[] = []
    vi.mocked(CoordinatorService.prototype.startPrepared).mockImplementation(async function (
      this: CoordinatorService,
      chatId,
      operationId,
    ) {
      claimed.push(this.store.takeDispatch('studio', chatId, operationId))
      return { state: 'accepted', operationId, chat: { nodeId: 'studio', chatId: 55 }, requestId: 'started' }
    })
    person((form) => choose(form, { ...provider, effort: 'high' }))
    await run({ task_id: card.id, effort: 'low' })
    expect(claimed).toMatchObject([
      { input: { taskId: card.id, assignee: { effort: 'high' } }, config: { effort: 'high' } },
    ])
    attachHostApprovalStream(parent, (part) => {
      if (part.type === 'tool-approval-request')
        setTimeout(() => resolveHostApproval(parent, part.approvalId, { type: 'deny' }))
    })
    expect(await run({ task_id: card.id })).toMatchObject({ state: 'cancelled' })
    expect(claimed).toHaveLength(1)
  })

  it("offers the agent's permission modes and passes on the one picked", async () => {
    start('Do it')
    const claimed: unknown[] = []
    vi.mocked(CoordinatorService.prototype.startPrepared).mockImplementation(async function (
      this: CoordinatorService,
      chatId,
      operationId,
    ) {
      claimed.push(this.store.takeDispatch('studio', chatId, operationId))
      return { state: 'accepted', operationId, chat: { nodeId: 'studio', chatId: 55 }, requestId: 'started' }
    })
    // Last worked on by the same agent in plan mode.
    const last = storage.createChat({
      tp: 'chat',
      title: '',
      providerId: 'codex',
      updatedAt: 1,
      metadata: { modeId: 'plan' },
    })
    storage.taskUpdate(card.id, { executionChatId: last }, { type: 'system', name: 'test' })
    const shown = person((form) => choose(form, { ...provider, modeId: 'approveForMe' }))
    await run({ task_id: card.id, agent_type: 'codex' })
    expect(shown[0].providers[0].modes?.map((m) => m.id)).toEqual(['requestApproval', 'approveForMe', 'plan'])
    expect(shown[0].runs[0].suggested.modeId).toBe('plan')
    expect(claimed).toMatchObject([{ input: { assignee: { modeId: 'approveForMe' } } }])
  })

  it('refuses a permission mode the agent does not have', async () => {
    start('Do it')
    let taken: unknown
    attachHostApprovalStream(parent, (part) => {
      if (part.type !== 'tool-approval-request') return
      const form = part.toolCall.input as DispatchConfirmInput
      setTimeout(() => {
        taken = resolveHostApproval(parent, part.approvalId, {
          type: 'allow',
          updatedInput: { answers: { runs: choose(form, { ...provider, modeId: 'yolo' }) } },
        })
        resolveHostApproval(parent, part.approvalId, { type: 'deny' })
      })
    })
    expect(await run({ task_id: card.id })).toMatchObject({ state: 'cancelled' })
    expect(taken).toBe(false)
  })

  it('takes several cards in one form, each once', async () => {
    const child = create({ parentTaskId: card.id })
    start('Do both')
    const shown = person((form) => choose(form, provider))
    await expect(run({ runs: [{ task_id: card.id }, { task_id: card.id }] })).rejects.toMatchObject({
      code: 'duplicate_task',
    })
    expect(await run({ runs: [{ task_id: card.id }, { task_id: child.taskId }] })).toMatchObject({
      runs: [{ state: 'accepted' }, { state: 'accepted' }],
    })
    expect(shown.map((form) => form.runs.map((row) => row.task?.title))).toEqual([['Checkout', 'API']])
  })

  it('refuses cards of nobody or of another project, and Bots', async () => {
    const other = storage.taskCreate({ projectId: repository, title: 'Not linked' })
    start('Do it')
    await expect(run({ task_id: other.id })).rejects.toMatchObject({ code: 'task_not_linked' })
    await expect(run({ task_id: 999 })).rejects.toMatchObject({ code: 'task_not_found' })
    await expect(run({ task_id: card.id, bot_id: 1 })).rejects.toMatchObject({ code: 'bot_not_in_project' })
    storage.taskUpdate(card.id, { status: 'cancelled' })
    await expect(run({ task_id: card.id })).rejects.toMatchObject({ code: 'task_closed' })
    expect(CoordinatorService.prototype.startPrepared).not.toHaveBeenCalled()
  })
})

describe('sub-tasks created on a project', () => {
  it('belong to the project through their parent, one level deep', () => {
    const store = storage.coordinators
    const { taskId } = create({ parentTaskId: card.id })
    const child = storage.taskGet(taskId)!
    expect(child.parentTaskId).toBe(card.id)
    expect(store.projectOfTask('studio', child)?.logicalProjectId).toBe(projectId)
    expect(
      store
        .get('studio', projectId)
        .links.filter((l) => l.target.kind === 'task')
        .map((l) => l.target.id),
    ).toEqual([card.id])
    expect(() => create({ parentTaskId: taskId })).toThrow(expect.objectContaining({ code: 'invalid_parent_task' }))
    const other = storage.taskCreate({ projectId: repository, title: 'Not linked' })
    expect(() => create({ parentTaskId: other.id })).toThrow(expect.objectContaining({ code: 'task_not_linked' }))
  })

  it('wait for the cards they are blocked by', async () => {
    const { taskId } = create({ parentTaskId: card.id, blockedBy: [card.id] })
    expect(storage.taskGet(taskId)!.blockedBy).toEqual([card.id])
    const other = storage.taskCreate({ projectId: repository, title: 'Not linked' })
    expect(() => create({ blockedBy: [other.id] })).toThrow(expect.objectContaining({ code: 'invalid_blocker' }))
    start('Do it')
    person((form) => choose(form, provider))
    await expect(run({ task_id: taskId })).rejects.toThrow(/block/i)
  })
})
