import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({ storage: undefined as unknown }))
vi.mock('../local-identity.js', async (original) => ({
  ...(await original<typeof import('../local-identity.js')>()),
  selfNodeId: () => 'studio',
}))
vi.mock('../ai/state.js', async (original) => ({
  ...(await original<typeof import('../ai/state.js')>()),
  getChatStorage: () => host.storage,
}))

import type { DispatchInput, CoordinatorMemory } from '@shared/coordinators'
import { coordinatorRoutes } from '../../routes/coordinators.js'
import { SqliteStorage } from '../../storage/sqlite.js'
import type { Task } from '../../types/task.js'
import { TaskBoardService } from '../agent-comm/task-board-service.js'
import * as remote from './remote.js'
import { coordinatorDirectory, prepareCoordinatorTurn } from './runtime.js'
import { CoordinatorService } from './service.js'
import { taskProjectRules } from './task-rules.js'

// Run under Electron's Node to match the native SQLite ABI.
const logicalProjectId = randomUUID()
const provider = { providerId: 'codex', model: 'gpt-6' }
const RULE = '- Never touch the billing tables.'
const INSTRUCTIONS = 'Ship weekly and keep me posted.'
let home: string
let storage: SqliteStorage
let main: number
let repository: number

const saveRules = (text: string) =>
  writeFileSync(join(coordinatorDirectory({ kind: 'project', logicalProjectId }), 'rules.md'), text)
const turn = (chatId: number) =>
  prepareCoordinatorTurn(storage.coordinators, { chatId, messages: [] }, storage.getChatMeta(chatId) ?? undefined)!
const link = (task: Task) =>
  storage.coordinators.link('studio', logicalProjectId, { nodeId: 'studio', kind: 'task', id: task.id }, randomUUID())
const read = (task: Task) => new TaskBoardService(storage, repository).get(task.number)

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'project-rules-'))
  vi.stubEnv('OPERON_HOME', home)
  storage = new SqliteStorage(':memory:')
  host.storage = storage
  main = storage.coordinators.create('studio', {
    logicalProjectId,
    name: 'Shop',
    instructions: INSTRUCTIONS,
    ...provider,
  }).coordinatorRef.chatId
  repository = storage.createProject({ name: 'shop', rootPath: join(home, 'repo') }).id
})
afterEach(() => {
  vi.restoreAllMocks()
  storage?.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('project rules in a turn', () => {
  const thread = (binding: Record<string, unknown>) =>
    storage.createChat({
      tp: 'chat',
      title: 'Thread',
      updatedAt: 1,
      ...provider,
      metadata: {
        externalAgent: {
          agentId: 'a',
          description: 'Thread',
          model: 'gpt-6',
          operationId: 'op',
          parentChatId: main,
          ...binding,
        },
      },
    })

  it('gives the project chat its instructions, the rules and how to keep them', () => {
    saveRules(RULE)
    const {
      sections,
      turn: { instructions },
    } = turn(main)
    expect(sections['project instructions']).toBe(INSTRUCTIONS)
    expect(sections['rules.md']).toContain(RULE)
    expect(instructions).toContain('## Project rules')
  })

  it('gives a thread the rules but not the instructions', () => {
    saveRules(RULE)
    const {
      sections,
      turn: { instructions },
    } = turn(thread({}))
    expect(sections['rules.md']).toContain(RULE)
    expect(sections).not.toHaveProperty('project instructions')
    expect(instructions).not.toContain(INSTRUCTIONS)
    expect(instructions).toContain('never edit it')
  })

  it('keeps the section when there are no rules, so the first one is only a change', () => {
    const before = turn(main).sections
    saveRules(RULE)
    const after = turn(main).sections
    expect(before['rules.md']).toContain('(none)')
    expect(Object.keys(after)).toEqual(Object.keys(before))
  })

  it('uses the rules a thread from another machine was sent', () => {
    saveRules('- A rule of an unrelated local project.')
    const remoteParent = { nodeId: 'air', chatId: 5 }
    const root = home
    const workspace = storage.createWorkspace(repository, { name: 'main', branchName: 'main', worktreePath: root })
    const chatId = storage.createChat({
      tp: 'chat',
      title: 'Thread',
      updatedAt: 1,
      ...provider,
      workspaceId: workspace.id,
      metadata: {
        externalAgent: {
          agentId: 'a',
          description: 'Thread',
          model: 'gpt-6',
          operationId: 'op',
          parentChatId: 0,
          remoteParent,
          projectRules: RULE,
        },
      },
    })
    vi.spyOn(storage.coordinators, 'mirroredProject').mockReturnValue({ logicalProjectId: randomUUID() })
    const { sections } = turn(chatId)
    expect(sections['rules.md']).toContain(RULE)
    expect(sections['rules.md']).not.toContain('unrelated')
  })

  it('sends the rules, not the instructions, to another machine', async () => {
    saveRules(RULE)
    const air = 'a'.repeat(32)
    storage.coordinators.link(
      'studio',
      logicalProjectId,
      { nodeId: air, kind: 'repository', id: 1 },
      randomUUID(),
      'manual',
      true,
    )
    vi.spyOn(remote, 'fetchRemoteCatalog').mockResolvedValue({
      label: 'Air',
      bots: [],
      providers: [{ providerId: 'codex', name: 'Codex', models: [{ id: 'gpt-6', efforts: [] }] }],
      workspaces: [{ id: 3, project: 'App', projectId: 1, name: 'main' }],
    })
    const call = vi.spyOn(remote, 'callPeer').mockRejectedValue(new Error('offline'))
    const input: DispatchInput = {
      operationId: randomUUID(),
      prompt: 'Fix it',
      assignee: { kind: 'provider', ...provider },
      place: { kind: 'workspace', nodeId: air, workspaceId: 3 },
      worktree: 'shared',
    }
    await new CoordinatorService(storage.coordinators, 'studio').dispatch(main, input)
    expect(call).toHaveBeenCalledWith(air, 'dispatch', expect.objectContaining({ instructions: RULE }))
  })
})

describe('project rules on the Board', () => {
  it("come from the card's own project link, or its parent's", () => {
    saveRules(RULE)
    const parent = storage.taskCreate({ projectId: repository, title: 'Checkout' })
    const child = storage.taskCreate({ projectId: repository, title: 'API', parentTaskId: parent.id })
    const other = storage.taskCreate({ projectId: repository, title: 'Unrelated' })
    link(parent)
    const expected = [{ project: 'Shop', text: RULE }]
    expect(taskProjectRules(storage.coordinators, parent)).toEqual(expected)
    expect(taskProjectRules(storage.coordinators, child)).toEqual(expected)
    expect(taskProjectRules(storage.coordinators, other)).toEqual([])
  })

  it('stop applying when the project is archived', () => {
    saveRules(RULE)
    const task = storage.taskCreate({ projectId: repository, title: 'Checkout' })
    link(task)
    const { version } = storage.coordinators.get('studio', logicalProjectId)
    storage.coordinators.update('studio', logicalProjectId, { version, archived: true })
    expect(taskProjectRules(storage.coordinators, task)).toEqual([])
  })
})

describe('get_project_task on a sub-task', () => {
  it('shows the parent description, the siblings and the rules', async () => {
    saveRules(RULE)
    const parent = storage.taskCreate({ projectId: repository, title: 'Checkout', description: 'Prices are in cents.' })
    const child = storage.taskCreate({
      projectId: repository,
      title: 'API',
      description: 'Add the endpoint',
      parentTaskId: parent.id,
    })
    const sibling = storage.taskCreate({ projectId: repository, title: 'Page', parentTaskId: parent.id })
    link(parent)
    const text = await read(child)
    expect(text).toContain(`## Parent task #${parent.number}: Checkout\nPrices are in cents.`)
    expect(text).toContain(`## Sibling tasks\n#${sibling.number} [todo] Page`)
    expect(text).toContain(`## Project rules (Shop)\n${RULE}`)
    expect(text).not.toContain('## Sub-tasks')
    const overview = await read(parent)
    expect(overview).toContain(`## Sub-tasks\n#${child.number} [todo] API\n#${sibling.number} [todo] Page`)
    expect(overview).not.toContain('## Parent task')
  })

  it('leaves the tickets of a spec to their design.md', async () => {
    const spec = storage.taskCreate({ projectId: repository, title: 'Spec', description: 'The request' })
    storage.specRunCreate({ taskId: spec.id, stage: 'building', config: {} } as unknown as Parameters<
      SqliteStorage['specRunCreate']
    >[0])
    const ticket = storage.taskCreate({ projectId: repository, title: 'Ticket', parentTaskId: spec.id })
    const text = await read(ticket)
    expect(text).toContain(`ticket of spec #${spec.number}`)
    expect(text).not.toContain('## Parent task')
  })
})

describe('the rules route', () => {
  const request = (chatId: number, body?: CoordinatorMemory) =>
    coordinatorRoutes(storage.coordinators).request(
      `/coordinators/${chatId}/rules`,
      body && { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
    )

  it('saves against the revision it read', async () => {
    const empty = (await (await request(main)).json()) as CoordinatorMemory
    expect(empty.text).toBe('')
    expect((await request(main, { text: RULE, revision: empty.revision })).status).toBe(200)
    expect(turn(main).sections['rules.md']).toContain(RULE)
    expect((await request(main, { text: 'Stale', revision: empty.revision })).status).toBe(409)
  })

  it('exists for projects only', async () => {
    const bot = storage.coordinators.openBot(
      storage.createAgent({ name: 'Mira', provider: 'codex', model: 'default' }).id,
    )
    expect((await request(bot)).status).toBe(404)
  })
})
